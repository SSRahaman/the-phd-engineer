"use client";
import { useEffect, useRef, useState } from "react";
import {
  Folder, FileText, FileImage, File as FileIcon, FolderPlus, Upload, ChevronRight,
  Home, Trash2, Download, Pencil, Check, X, LayoutGrid, List, Bot, User, Search, ArrowUpDown,
} from "lucide-react";
import { toast } from "./Toaster";
import { renderMarkdown } from "@/lib/markdown";
import { fmtTs } from "@/lib/fmt";

/*
  Drive — a workspace file manager over the ObjectStore. Grid + list views (list
  uses kflow's animated accent-bar rows), inline rename, added/modified times,
  and who added it (Claude vs you). Markdown opens in a viewer/editor (the MD
  store); images render; anything else downloads.
*/

interface Node { id: string; parentId: string | null; kind: "folder" | "file"; name: string; contentType: string | null; size: number; color: string | null; addedBy: string; createdAt: string; updatedAt: string }
const human = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const ext = (n: Node) => (n.name.includes(".") ? n.name.split(".").pop()!.toLowerCase() : "");
const isSvg = (n: Node) => n.contentType === "image/svg+xml" || ext(n) === "svg";
const isImg = (n: Node) => (n.contentType || "").startsWith("image/");
const isMd = (n: Node) => (n.contentType || "") === "text/markdown" || /\.md$/i.test(n.name);

/** Multi-select type filters (folder / image / svg / pdf / md / code / …). */
const TYPE_FILTERS: { id: string; label: string; match: (n: Node) => boolean }[] = [
  { id: "folder", label: "Folders", match: (n) => n.kind === "folder" },
  { id: "image", label: "Images", match: (n) => isImg(n) && !isSvg(n) },
  { id: "svg", label: "SVG", match: isSvg },
  { id: "pdf", label: "PDF", match: (n) => ext(n) === "pdf" },
  { id: "md", label: "Markdown", match: (n) => ext(n) === "md" || n.contentType === "text/markdown" },
  { id: "js", label: "JS/TS", match: (n) => ["js", "jsx", "ts", "tsx", "mjs", "cjs"].includes(ext(n)) },
  { id: "css", label: "CSS", match: (n) => ["css", "scss", "sass", "less"].includes(ext(n)) },
  { id: "json", label: "JSON", match: (n) => ext(n) === "json" },
  { id: "sheet", label: "Sheets", match: (n) => ["xlsx", "xls", "csv"].includes(ext(n)) },
];
const SORTS = [
  { id: "name", label: "Name" }, { id: "added", label: "Added" }, { id: "modified", label: "Modified" }, { id: "size", label: "Size" },
] as const;
type SortId = typeof SORTS[number]["id"];
function sortNodes(list: Node[], by: SortId, dir: 1 | -1): Node[] {
  const cmp = (a: Node, b: Node) =>
    by === "name" ? a.name.localeCompare(b.name)
      : by === "size" ? a.size - b.size
      : (by === "added" ? a.createdAt : a.updatedAt).localeCompare(by === "added" ? b.createdAt : b.updatedAt);
  // folders always first, then by the chosen key
  return [...list].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "folder" ? -1 : 1) || cmp(a, b) * dir);
}
const NodeIcon = ({ n, size = 24 }: { n: Node; size?: number }) =>
  n.kind === "folder" ? <Folder size={size} color={n.color || "var(--accent)"} />
    : isImg(n) ? <FileImage size={size} className="muted" /> : isMd(n) ? <FileText size={size} color="var(--accent)" /> : <FileIcon size={size} className="muted" />;

export function DriveManager() {
  const [parentId, setParentId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [path, setPath] = useState<Node[]>([]);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [newFolder, setNewFolder] = useState("");
  const [preview, setPreview] = useState<{ node: Node; content?: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Node[]>([]);
  const [filters, setFilters] = useState<Set<string>>(new Set());
  const [sortBy, setSortBy] = useState<SortId>("name");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const fileRef = useRef<HTMLInputElement>(null);

  function load(pid: string | null) {
    fetch(`/api/drive${pid ? `?parent=${pid}` : ""}`).then((r) => r.json()).then((d) => { setNodes(d.nodes); setPath(d.path); }).catch(() => {});
  }
  useEffect(() => { load(parentId); setPreview(null); setConfirmDel(null); setRenaming(null); }, [parentId]);
  useEffect(() => { const v = localStorage.getItem("phd-drive-view"); if (v === "list" || v === "grid") setView(v); }, []);
  const switchView = (v: "grid" | "list") => { setView(v); localStorage.setItem("phd-drive-view", v); };

  // Search is global (whole drive); folder browsing is scoped. Debounce keystrokes.
  const searching = query.trim().length > 0;
  useEffect(() => {
    const q = query.trim();
    if (!q) { setHits([]); return; }
    const t = setTimeout(() => { fetch(`/api/drive/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).then((d) => setHits(d.nodes || [])).catch(() => {}); }, 200);
    return () => clearTimeout(t);
  }, [query]);

  // What the grid/list actually renders: search hits or the current folder, then
  // type-filtered (ANY selected type matches) and sorted (folders stay on top).
  const active = TYPE_FILTERS.filter((f) => filters.has(f.id));
  const displayed = sortNodes(
    (searching ? hits : nodes).filter((n) => active.length === 0 || active.some((f) => f.match(n))),
    sortBy, sortDir,
  );
  const toggleFilter = (id: string) => setFilters((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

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
    if (renaming) return;
    if (n.kind === "folder") { setQuery(""); setParentId(n.id); return; }
    setEditing(null);
    if (isMd(n) || (n.contentType || "").startsWith("text/")) { const r = await fetch(`/api/drive/${n.id}`); const d = await r.json(); setPreview({ node: n, content: d.content ?? "" }); }
    else setPreview({ node: n });
  }
  async function saveDoc(node: Node, content: string) {
    const res = await fetch("/api/drive/doc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ parentId: node.parentId, name: node.name, content }) });
    if (res.ok) { setPreview({ node, content }); setEditing(null); load(parentId); toast("Saved", "success"); }
  }
  async function doRename() {
    if (!renaming || !renaming.name.trim()) { setRenaming(null); return; }
    await fetch(`/api/drive/${renaming.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: renaming.name.trim() }) });
    setRenaming(null); load(parentId);
  }
  async function del(n: Node) {
    const res = await fetch(`/api/drive/${n.id}`, { method: "DELETE" }); setConfirmDel(null);
    if (res.ok) { const d = await res.json(); if (preview?.node.id === n.id) setPreview(null); load(parentId); toast(`Deleted (${d.removed} item${d.removed === 1 ? "" : "s"})`, "info"); }
  }
  const who = (n: Node) => n.addedBy === "ai"
    ? <span className="chip" style={{ fontSize: ".64rem" }}><Bot size={10} /> Claude</span>
    : <span className="muted" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".2rem" }}><User size={10} /> You</span>;

  const RenameInput = ({ n }: { n: Node }) => (
    <input autoFocus className="input" style={{ padding: ".15rem .35rem", fontSize: ".8rem" }} value={renaming!.name}
      onClick={(e) => e.stopPropagation()} onChange={(e) => setRenaming({ id: n.id, name: e.target.value })}
      onKeyDown={(e) => { if (e.key === "Enter") doRename(); if (e.key === "Escape") setRenaming(null); }} onBlur={doRename} />
  );
  const Actions = ({ n }: { n: Node }) => (
    <div style={{ display: "flex", gap: ".15rem", alignItems: "center" }} onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-ghost" style={{ padding: 3 }} title="Rename" onClick={() => setRenaming({ id: n.id, name: n.name })}><Pencil size={12} className="muted" /></button>
      {n.kind === "file" && <a className="btn btn-ghost" style={{ padding: 3 }} href={`/api/drive/${n.id}/raw?download=1`} title="Download"><Download size={12} className="muted" /></a>}
      {confirmDel === n.id
        ? <button className="btn btn-ghost" style={{ padding: "1px 5px", fontSize: ".64rem", color: "var(--danger)" }} onClick={() => del(n)}>Delete{n.kind === "folder" ? " all?" : "?"}</button>
        : <button className="btn btn-ghost" style={{ padding: 3 }} title="Delete" onClick={() => setConfirmDel(n.id)}><Trash2 size={12} color="var(--danger)" /></button>}
    </div>
  );

  return (
    <div>
      {/* breadcrumb + view toggle */}
      <div style={{ display: "flex", alignItems: "center", gap: ".2rem", flexWrap: "wrap", marginBottom: ".9rem", fontSize: ".85rem" }}>
        <button className="btn btn-ghost" style={{ padding: ".25rem .5rem" }} onClick={() => setParentId(null)}><Home size={14} /> Drive</button>
        {path.map((p) => (
          <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
            <ChevronRight size={13} className="muted" />
            <button className="btn btn-ghost" style={{ padding: ".25rem .5rem" }} onClick={() => setParentId(p.id)}>{p.name}</button>
          </span>
        ))}
        <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
          <button className="btn btn-ghost" style={{ padding: ".3rem", color: view === "grid" ? "var(--accent)" : "var(--muted)" }} onClick={() => switchView("grid")} title="Grid"><LayoutGrid size={16} /></button>
          <button className="btn btn-ghost" style={{ padding: ".3rem", color: view === "list" ? "var(--accent)" : "var(--muted)" }} onClick={() => switchView("list")} title="List"><List size={16} /></button>
        </div>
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

      {/* search + type filters + sort */}
      <div style={{ display: "flex", gap: ".6rem", flexWrap: "wrap", alignItems: "center", marginBottom: ".8rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", background: "var(--sunken)", borderRadius: 9, padding: ".3rem .6rem", flex: "1 1 220px", maxWidth: 340 }}>
          <Search size={14} className="muted" />
          <input className="input" style={{ background: "transparent", padding: 0, flex: 1, fontSize: ".82rem" }} placeholder="search the whole drive…" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && <button className="btn btn-ghost" style={{ padding: 2 }} onClick={() => setQuery("")}><X size={13} className="muted" /></button>}
        </div>
        <div style={{ display: "flex", gap: ".3rem", alignItems: "center", flexWrap: "wrap" }}>
          {TYPE_FILTERS.map((f) => {
            const on = filters.has(f.id);
            return <button key={f.id} className="btn btn-ghost phd-tip-host" onClick={() => toggleFilter(f.id)}
              style={{ padding: ".2rem .55rem", fontSize: ".72rem", borderRadius: 20, border: `1px solid ${on ? "var(--accent)" : "var(--line)"}`, color: on ? "var(--accent)" : "var(--muted)", background: on ? "color-mix(in srgb, var(--accent) 12%, transparent)" : "transparent" }}>{f.label}</button>;
          })}
          {filters.size > 0 && <button className="btn btn-ghost" style={{ padding: ".2rem .4rem", fontSize: ".7rem" }} onClick={() => setFilters(new Set())}>clear</button>}
        </div>
        <div style={{ display: "flex", gap: ".25rem", alignItems: "center", marginLeft: "auto" }}>
          <ArrowUpDown size={13} className="muted" />
          <select className="input" style={{ padding: ".3rem .4rem", fontSize: ".76rem" }} value={sortBy} onChange={(e) => setSortBy(e.target.value as SortId)}>
            {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <button className="btn btn-ghost" style={{ padding: ".25rem .45rem", fontSize: ".72rem" }} onClick={() => setSortDir((d) => (d === 1 ? -1 : 1))} title={sortDir === 1 ? "Ascending" : "Descending"}>{sortDir === 1 ? "↑" : "↓"}</button>
        </div>
      </div>
      {searching && <p className="muted" style={{ fontSize: ".76rem", marginTop: "-.4rem", marginBottom: ".7rem" }}>{displayed.length} result{displayed.length === 1 ? "" : "s"} across the whole drive for “{query.trim()}”.</p>}

      <div style={{ display: "grid", gridTemplateColumns: preview ? "1fr minmax(300px, 460px)" : "1fr", gap: "1rem", alignItems: "start" }}>
        {/* files (drop zone) */}
        <div
          onDragOver={(e) => { e.preventDefault(); setDropping(true); }} onDragLeave={() => setDropping(false)}
          onDrop={(e) => { e.preventDefault(); setDropping(false); const fs = Array.from(e.dataTransfer.files); if (fs.length) uploadFiles(fs); }}
          style={{ border: `1.5px dashed ${dropping ? "var(--accent)" : "transparent"}`, borderRadius: 12, padding: dropping ? ".5rem" : 0, minHeight: 120, transition: "border-color .12s" }}>
          {displayed.length === 0 ? <p className="muted" style={{ fontSize: ".85rem", padding: "1rem" }}>{searching ? "No files match your search." : filters.size > 0 ? "No items match the selected filters." : "Empty — drag files here, upload, or create a folder / markdown doc."}</p>
            : view === "grid" ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(140px,1fr))", gap: ".6rem" }}>
                {displayed.map((n) => (
                  <div key={n.id} className="card phd-drive-card phd-fade-in" style={{ padding: ".55rem", position: "relative", background: preview?.node.id === n.id ? "var(--sunken)" : undefined }} onClick={() => openNode(n)}>
                    <div style={{ height: 62, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--sunken)", borderRadius: 8, overflow: "hidden" }}>
                      {isImg(n) ? <img src={`/api/drive/${n.id}/raw`} alt={n.name} style={{ maxWidth: "100%", maxHeight: "100%" }} /> : <NodeIcon n={n} size={26} />}
                    </div>
                    {renaming?.id === n.id ? <div style={{ marginTop: ".35rem" }}><RenameInput n={n} /></div>
                      : <div style={{ fontSize: ".74rem", marginTop: ".35rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={n.name}>{n.name}</div>}
                    <div className="muted" style={{ fontSize: ".62rem", display: "flex", justifyContent: "space-between", marginTop: ".1rem" }}><span>{n.kind === "folder" ? "folder" : human(n.size)}</span>{who(n)}</div>
                    <div className="muted" style={{ fontSize: ".6rem", marginTop: ".1rem" }} title={`added ${fmtTs(n.createdAt)}`}>mod {fmtTs(n.updatedAt)}</div>
                    <div style={{ marginTop: ".25rem" }}><Actions n={n} /></div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="phd-drive-list phd-fade-in">
                <div style={{ display: "grid", gridTemplateColumns: "1fr 90px 150px 150px 80px 90px", gap: ".5rem", padding: ".45rem .7rem", borderBottom: "1px solid var(--line)", fontSize: ".7rem", fontWeight: 600 }} className="muted">
                  <span>Name</span><span>Added by</span><span>Added</span><span>Modified</span><span>Size</span><span></span>
                </div>
                {displayed.map((n) => (
                  <div key={n.id} className="phd-drive-row" style={{ display: "grid", gridTemplateColumns: "1fr 90px 150px 150px 80px 90px", gap: ".5rem", padding: ".45rem .7rem", alignItems: "center", borderBottom: "1px solid var(--line)", fontSize: ".8rem" }} onClick={() => openNode(n)}>
                    <span style={{ display: "flex", alignItems: "center", gap: ".45rem", minWidth: 0 }}>
                      <NodeIcon n={n} size={16} />
                      {renaming?.id === n.id ? <RenameInput n={n} /> : <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.name}</span>}
                    </span>
                    <span>{who(n)}</span>
                    <span className="muted" style={{ fontSize: ".72rem" }}>{fmtTs(n.createdAt)}</span>
                    <span className="muted" style={{ fontSize: ".72rem" }}>{fmtTs(n.updatedAt)}</span>
                    <span className="muted" style={{ fontSize: ".72rem" }}>{n.kind === "folder" ? "—" : human(n.size)}</span>
                    <Actions n={n} />
                  </div>
                ))}
              </div>
            )}
        </div>

        {/* preview pane */}
        {preview && (
          <div className="card phd-fade-in" style={{ padding: "1rem", position: "sticky", top: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".7rem" }}>
              <NodeIcon n={preview.node} size={16} />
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
            <div className="muted" style={{ fontSize: ".7rem", marginTop: ".7rem", display: "flex", justifyContent: "space-between" }}>
              <span>added {fmtTs(preview.node.createdAt)} · {preview.node.addedBy === "ai" ? "Claude" : "you"}</span><span>mod {fmtTs(preview.node.updatedAt)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
