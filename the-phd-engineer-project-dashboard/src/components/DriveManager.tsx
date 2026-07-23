"use client";
import { useEffect, useRef, useState } from "react";
import {
  Folder, FileText, FileImage, File as FileIcon, FolderPlus, Upload, Plus, ChevronRight,
  Home, Trash2, Download, Pencil, Check, X,
} from "lucide-react";
import { toast } from "./Toaster";
import { renderMarkdown } from "@/lib/markdown";
import { fmtTs } from "@/lib/fmt";

/*
  Drive — a workspace file manager over the ObjectStore (Pass 9). Folders + files
  in a tree, breadcrumb navigation, drag-and-drop upload, and a preview pane where
  images render, markdown opens in a VIEWER (with an editor — the MD store), and
  anything else offers a download.
*/

interface Node { id: string; parentId: string | null; kind: "folder" | "file"; name: string; contentType: string | null; size: number; color: string | null; updatedAt: string }
const human = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const isImg = (n: Node) => (n.contentType || "").startsWith("image/");
const isMd = (n: Node) => (n.contentType || "") === "text/markdown" || /\.md$/i.test(n.name);

export function DriveManager() {
  const [parentId, setParentId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [path, setPath] = useState<Node[]>([]);
  const [newFolder, setNewFolder] = useState("");
  const [preview, setPreview] = useState<{ node: Node; content?: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function load(pid: string | null) {
    fetch(`/api/drive${pid ? `?parent=${pid}` : ""}`).then((r) => r.json()).then((d) => { setNodes(d.nodes); setPath(d.path); }).catch(() => {});
  }
  useEffect(() => { load(parentId); setPreview(null); setConfirmDel(null); }, [parentId]);

  async function uploadFiles(files: File[]) {
    for (const f of files) {
      const res = await fetch(`/api/drive/upload?${parentId ? `parent=${parentId}&` : ""}name=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "content-type": f.type || "application/octet-stream" }, body: f });
      if (res.ok) toast(`Uploaded ${f.name}`, "success"); else toast((await res.json().catch(() => ({}))).error || "upload failed", "error");
    }
    load(parentId);
  }
  async function addFolder() {
    if (!newFolder.trim()) return;
    const res = await fetch("/api/drive/folder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ parentId, name: newFolder.trim() }) });
    if (res.ok) { setNewFolder(""); load(parentId); } else toast("could not create folder", "error");
  }
  async function newDoc() {
    const res = await fetch("/api/drive/doc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ parentId, name: "Untitled.md", content: "# Untitled\n" }) });
    if (res.ok) { const n: Node = await res.json(); load(parentId); openNode(n); toast("Markdown doc created", "success"); }
  }
  async function openNode(n: Node) {
    if (n.kind === "folder") { setParentId(n.id); return; }
    setEditing(null);
    if (isMd(n) || (n.contentType || "").startsWith("text/")) { const r = await fetch(`/api/drive/${n.id}`); const d = await r.json(); setPreview({ node: n, content: d.content ?? "" }); }
    else setPreview({ node: n });
  }
  async function saveDoc(node: Node, content: string) {
    const res = await fetch("/api/drive/doc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ parentId: node.parentId, name: node.name, content }) });
    if (res.ok) { setPreview({ node, content }); setEditing(null); load(parentId); toast("Saved", "success"); }
  }
  async function rename(n: Node, name: string) { await fetch(`/api/drive/${n.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }); load(parentId); }
  async function del(n: Node) {
    const res = await fetch(`/api/drive/${n.id}`, { method: "DELETE" });
    setConfirmDel(null);
    if (res.ok) { const d = await res.json(); if (preview?.node.id === n.id) setPreview(null); load(parentId); toast(`Deleted (${d.removed} item${d.removed === 1 ? "" : "s"})`, "info"); }
  }

  return (
    <div>
      {/* breadcrumb */}
      <div style={{ display: "flex", alignItems: "center", gap: ".2rem", flexWrap: "wrap", marginBottom: ".9rem", fontSize: ".85rem" }}>
        <button className="btn btn-ghost" style={{ padding: ".25rem .5rem" }} onClick={() => setParentId(null)}><Home size={14} /> Drive</button>
        {path.map((p) => (
          <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
            <ChevronRight size={13} className="muted" />
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem" }} onClick={() => setParentId(p.id)}>{p.name}</button>
          </span>
        ))}
      </div>

      {/* toolbar */}
      <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", alignItems: "center", marginBottom: "1rem" }}>
        <button className="btn btn-accent" onClick={() => fileRef.current?.click()}><Upload size={15} /> Upload</button>
        <input ref={fileRef} type="file" hidden multiple onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length) uploadFiles(fs); e.target.value = ""; }} />
        <button className="btn" onClick={newDoc}><FileText size={15} /> New markdown</button>
        <div style={{ display: "flex", gap: ".3rem", alignItems: "center" }}>
          <input className="input" style={{ width: 140, padding: ".35rem .5rem" }} placeholder="new folder…" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addFolder()} />
          <button className="btn" onClick={addFolder}><FolderPlus size={15} /></button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: preview ? "1fr 1fr" : "1fr", gap: "1rem", alignItems: "start" }}>
        {/* file grid (drop zone) */}
        <div
          onDragOver={(e) => { e.preventDefault(); setDropping(true); }} onDragLeave={() => setDropping(false)}
          onDrop={(e) => { e.preventDefault(); setDropping(false); const fs = Array.from(e.dataTransfer.files); if (fs.length) uploadFiles(fs); }}
          style={{ border: `1.5px dashed ${dropping ? "var(--accent)" : "transparent"}`, borderRadius: 12, padding: dropping ? ".5rem" : 0, minHeight: 120, transition: "border-color .12s" }}>
          {nodes.length === 0 ? <p className="muted" style={{ fontSize: ".85rem", padding: "1rem" }}>Empty — drag files here, upload, or create a folder / markdown doc.</p> : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))", gap: ".6rem" }}>
              {nodes.map((n) => (
                <div key={n.id} className="card" style={{ padding: ".55rem", cursor: "pointer", position: "relative", background: preview?.node.id === n.id ? "var(--sunken)" : undefined }} onClick={() => openNode(n)}>
                  <div style={{ height: 62, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--sunken)", borderRadius: 8, overflow: "hidden" }}>
                    {n.kind === "folder" ? <Folder size={26} color={n.color || "var(--accent)"} />
                      : isImg(n) ? <img src={`/api/drive/${n.id}/raw`} alt={n.name} style={{ maxWidth: "100%", maxHeight: "100%" }} />
                      : isMd(n) ? <FileText size={24} color="var(--accent)" /> : <FileIcon size={24} className="muted" />}
                  </div>
                  <div style={{ fontSize: ".74rem", marginTop: ".35rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={n.name}>{n.name}</div>
                  <div className="muted" style={{ fontSize: ".64rem" }}>{n.kind === "folder" ? "folder" : human(n.size)}</div>
                  <div style={{ display: "flex", gap: ".15rem", marginTop: ".2rem" }} onClick={(e) => e.stopPropagation()}>
                    {n.kind === "file" && <a className="btn btn-ghost" style={{ padding: 3 }} href={`/api/drive/${n.id}/raw?download=1`} title="Download"><Download size={12} className="muted" /></a>}
                    {confirmDel === n.id
                      ? <button className="btn btn-ghost" style={{ padding: "1px 4px", marginLeft: "auto", fontSize: ".64rem", color: "var(--danger)" }} onClick={() => del(n)}>Delete{n.kind === "folder" ? " all?" : "?"}</button>
                      : <button className="btn btn-ghost" style={{ padding: 3, marginLeft: "auto" }} onClick={() => setConfirmDel(n.id)}><Trash2 size={12} color="var(--danger)" /></button>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* preview pane */}
        {preview && (
          <div className="card" style={{ padding: "1rem", position: "sticky", top: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".7rem" }}>
              {isImg(preview.node) ? <FileImage size={16} /> : isMd(preview.node) ? <FileText size={16} color="var(--accent)" /> : <FileIcon size={16} />}
              <strong style={{ flex: 1, fontSize: ".9rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{preview.node.name}</strong>
              {isMd(preview.node) && editing === null && <button className="btn btn-ghost" style={{ padding: 3 }} onClick={() => setEditing(preview.content ?? "")}><Pencil size={14} /></button>}
              <button className="btn btn-ghost" style={{ padding: 3 }} onClick={() => setPreview(null)}><X size={15} className="muted" /></button>
            </div>
            {isImg(preview.node) ? <img src={`/api/drive/${preview.node.id}/raw`} alt={preview.node.name} style={{ maxWidth: "100%", borderRadius: 8 }} />
              : editing !== null ? (
                <div style={{ display: "grid", gap: ".5rem" }}>
                  <textarea className="input" rows={16} style={{ fontFamily: "ui-monospace, monospace", fontSize: ".82rem" }} value={editing} onChange={(e) => setEditing(e.target.value)} />
                  <div style={{ display: "flex", gap: ".4rem" }}><button className="btn btn-accent" onClick={() => saveDoc(preview.node, editing)}><Check size={14} /> Save</button><button className="btn" onClick={() => setEditing(null)}>Cancel</button></div>
                </div>
              ) : isMd(preview.node) || preview.content !== undefined ? <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(preview.content || "") }} />
              : <div style={{ textAlign: "center", padding: "1rem" }}><a className="btn btn-accent" href={`/api/drive/${preview.node.id}/raw?download=1`}><Download size={14} /> Download {human(preview.node.size)}</a></div>}
            <div className="muted" style={{ fontSize: ".7rem", marginTop: ".7rem" }}>updated {fmtTs(preview.node.updatedAt)}</div>
          </div>
        )}
      </div>
    </div>
  );
}
