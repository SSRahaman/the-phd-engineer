"use client";
import { useEffect, useState } from "react";
import { FileText, FolderTree, TriangleAlert, Plus, Pencil, Trash2, Check, BookOpen, Code2, Users } from "lucide-react";
import { toast } from "./Toaster";
import { renderMarkdown } from "@/lib/markdown";
import { fmtTs } from "@/lib/fmt";

/*
  The Documentation surface (Pass 8): DEVELOPER docs (the project's own dir-wise
  .md files, read from disk, + a "folders missing a README" nudge, + authored dev
  docs) and USER documentation (authored guides). Everything renders as markdown.
  The AI writes docs via phd_add_doc; dir-wise READMEs are surfaced from the index.
*/

interface Doc { id: string; kind: string; title: string; content: string; updatedAt: string }
interface DocsIndex { files: string[]; undocumentedDirs: string[] }
type Selected = { type: "file"; path: string } | { type: "doc"; id: string } | null;

export function DocsTab({ projectId, docsIndex }: { projectId: string; docsIndex: DocsIndex }) {
  const [sub, setSub] = useState<"dev" | "user">("dev");
  const [docs, setDocs] = useState<Doc[]>([]);
  const [sel, setSel] = useState<Selected>(null);
  const [fileContent, setFileContent] = useState<string>("");
  const [editing, setEditing] = useState<{ id?: string; title: string; content: string } | null>(null);

  const load = () => fetch(`/api/projects/${projectId}/docs`).then((r) => r.json()).then(setDocs).catch(() => {});
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSel(null); setEditing(null); }, [sub]);

  async function openFile(path: string) {
    setSel({ type: "file", path }); setEditing(null); setFileContent("Loading…");
    const res = await fetch(`/api/projects/${projectId}/file?path=${encodeURIComponent(path)}`);
    setFileContent(res.ok ? (await res.json()).content : "Could not read this file.");
  }
  async function saveDoc() {
    if (!editing || !editing.title.trim()) return;
    const url = editing.id ? `/api/docs/${editing.id}` : `/api/projects/${projectId}/docs`;
    const method = editing.id ? "PATCH" : "POST";
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: sub, title: editing.title, content: editing.content }) });
    if (res.ok) { const d: Doc = await res.json(); await load(); setEditing(null); setSel({ type: "doc", id: d.id }); toast("Saved", "success"); }
    else toast("could not save", "error");
  }
  async function delDoc(id: string) { await fetch(`/api/docs/${id}`, { method: "DELETE" }); setSel(null); load(); }

  const mine = docs.filter((d) => d.kind === sub);
  const selectedDoc = sel?.type === "doc" ? docs.find((d) => d.id === sel.id) : null;

  return (
    <div>
      <div style={{ display: "flex", gap: ".4rem", marginBottom: "1rem" }}>
        <button className={`btn ${sub === "dev" ? "btn-accent" : ""}`} onClick={() => setSub("dev")}><Code2 size={15} /> Developer</button>
        <button className={`btn ${sub === "user" ? "btn-accent" : ""}`} onClick={() => setSub("user")}><Users size={15} /> User documentation</button>
      </div>

      {sub === "dev" && docsIndex.undocumentedDirs.length > 0 && (
        <div className="card" style={{ padding: ".7rem .85rem", marginBottom: "1rem", borderLeft: "3px solid var(--warn)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 600, fontSize: ".85rem" }}><TriangleAlert size={15} color="var(--warn)" /> {docsIndex.undocumentedDirs.length} folder(s) have code but no README.md</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".3rem", marginTop: ".4rem" }}>
            {docsIndex.undocumentedDirs.slice(0, 30).map((d) => <span key={d} className="chip" style={{ fontFamily: "ui-monospace, monospace", fontSize: ".68rem" }}>{d}</span>)}
          </div>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(200px, 240px) 1fr", gap: "1rem", alignItems: "start" }}>
        {/* list pane */}
        <div style={{ display: "grid", gap: ".9rem" }}>
          {sub === "dev" && docsIndex.files.length > 0 && (
            <div>
              <div className="muted" style={{ fontSize: ".72rem", fontWeight: 600, marginBottom: ".3rem" }}>From the codebase ({docsIndex.files.length})</div>
              <div className="card" style={{ padding: ".3rem", maxHeight: 260, overflow: "auto" }}>
                {docsIndex.files.map((f) => (
                  <div key={f} onClick={() => openFile(f)} title={f}
                    style={{ display: "flex", alignItems: "center", gap: ".35rem", padding: ".3rem .4rem", borderRadius: 5, cursor: "pointer", fontSize: ".76rem", background: sel?.type === "file" && sel.path === f ? "var(--sunken)" : undefined }}>
                    <FolderTree size={12} className="muted" style={{ flexShrink: 0 }} /> <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: ".3rem" }}>
              <span className="muted" style={{ fontSize: ".72rem", fontWeight: 600 }}>{sub === "dev" ? "Authored dev docs" : "User guides"} ({mine.length})</span>
              <button className="btn btn-ghost" style={{ padding: ".15rem .4rem" }} onClick={() => { setEditing({ title: "", content: "" }); setSel(null); }}><Plus size={13} /></button>
            </div>
            <div className="card" style={{ padding: ".3rem" }}>
              {mine.length === 0 ? <p className="muted" style={{ padding: ".5rem", fontSize: ".76rem" }}>None yet.</p> : mine.map((d) => (
                <div key={d.id} onClick={() => { setSel({ type: "doc", id: d.id }); setEditing(null); }}
                  style={{ display: "flex", alignItems: "center", gap: ".35rem", padding: ".35rem .4rem", borderRadius: 5, cursor: "pointer", fontSize: ".8rem", background: sel?.type === "doc" && sel.id === d.id ? "var(--sunken)" : undefined }}>
                  <FileText size={13} color="var(--accent)" style={{ flexShrink: 0 }} /> <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.title}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* content pane */}
        <div className="card" style={{ padding: "1.1rem", minHeight: 220 }}>
          {editing ? (
            <div style={{ display: "grid", gap: ".5rem" }}>
              <input className="input" placeholder="Doc title" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              <textarea className="input" rows={16} style={{ fontFamily: "ui-monospace, monospace", fontSize: ".82rem" }} placeholder="# Heading&#10;Markdown content…" value={editing.content} onChange={(e) => setEditing({ ...editing, content: e.target.value })} />
              <div style={{ display: "flex", gap: ".4rem" }}>
                <button className="btn btn-accent" onClick={saveDoc}><Check size={14} /> Save</button>
                <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </div>
          ) : selectedDoc ? (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".6rem" }}>
                <h2 style={{ fontSize: "1.2rem", fontWeight: 700, flex: 1 }}>{selectedDoc.title}</h2>
                <button className="btn btn-ghost" onClick={() => setEditing({ id: selectedDoc.id, title: selectedDoc.title, content: selectedDoc.content })}><Pencil size={14} /></button>
                <button className="btn btn-ghost" onClick={() => delDoc(selectedDoc.id)}><Trash2 size={14} color="var(--danger)" /></button>
              </div>
              <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(selectedDoc.content) }} />
              <div className="muted" style={{ fontSize: ".7rem", marginTop: ".8rem" }}>updated {fmtTs(selectedDoc.updatedAt)}</div>
            </div>
          ) : sel?.type === "file" ? (
            <div>
              <div className="muted" style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace", marginBottom: ".6rem" }}>{sel.path}</div>
              <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(fileContent) }} />
            </div>
          ) : (
            <div style={{ textAlign: "center", color: "var(--muted)", padding: "2rem 0" }}>
              <BookOpen size={24} /><p style={{ fontSize: ".85rem", marginTop: ".4rem" }}>Select a doc, or create one. {sub === "dev" ? "Developer docs include your codebase's own README/.md files." : "User guides are the docs your users read."}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
