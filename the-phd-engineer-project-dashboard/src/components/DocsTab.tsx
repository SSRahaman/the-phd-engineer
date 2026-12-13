"use client";
import { useEffect, useState } from "react";
import { FileText, FolderTree, TriangleAlert, Plus, Pencil, Trash2, Check, BookOpen, Code2, Users, ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "./Toaster";
import { MarkdownEditor } from "./MarkdownEditor";
import { useBenchApps, AppScopePicker } from "./AppScope";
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

export function DocsTab({ projectId, docsIndex, defaultApp }: { projectId: string; docsIndex: DocsIndex; defaultApp?: string | null }) {
  const [sub, setSub] = useState<"dev" | "user">("dev");
  const [showGaps, setShowGaps] = useState(false); // the "missing README" list is collapsed by default
  const [docs, setDocs] = useState<Doc[]>([]);
  const [sel, setSel] = useState<Selected>(null);
  const [fileContent, setFileContent] = useState<string>("");
  const [editing, setEditing] = useState<{ id?: string; title: string; content: string } | null>(null);
  // A Frappe bench holds many apps, each with its OWN docs — scope like every other tab. "" = bench.
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");

  const load = () => fetch(`/api/projects/${projectId}/docs${app ? `?app=${encodeURIComponent(app)}` : ""}`).then((r) => r.json()).then(setDocs).catch(() => {});
  useEffect(() => { load(); }, [projectId, app]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSel(null); setEditing(null); }, [sub]);

  /*
    The "From the codebase" list must follow the ACTIVE app. `docsIndex` comes from the project
    index, which only covers the project's OWN app — so with another app in scope it listed the
    wrong app's README/.md files. When an app is picked we read that app's tree instead, and derive
    its "folders with no README" the same way.
  */
  const [appIndex, setAppIndex] = useState<DocsIndex | null>(null);
  useEffect(() => {
    if (!app) { setAppIndex(null); return; }
    let alive = true;
    fetch(`/api/projects/${projectId}/app-tree?app=${encodeURIComponent(app)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { dirs?: string[]; docs?: string[] } | null) => {
        if (!alive) return;
        const files = d?.docs ?? [];
        const has = new Set(files.map((f) => f.split("/").slice(0, -1).join("/")));
        setAppIndex({ files, undocumentedDirs: (d?.dirs ?? []).filter((dir) => !has.has(dir)) });
      })
      .catch(() => { if (alive) setAppIndex(null); });
    return () => { alive = false; };
  }, [projectId, app]);
  const index = appIndex ?? docsIndex;   // app in scope → that app's files; else the project's

  async function openFile(path: string) {
    setSel({ type: "file", path }); setEditing(null); setFileContent("Loading…");
    const res = await fetch(`/api/projects/${projectId}/file?path=${encodeURIComponent(path)}${app ? `&app=${encodeURIComponent(app)}` : ""}`);
    setFileContent(res.ok ? (await res.json()).content : "Could not read this file.");
  }
  async function saveDoc() {
    if (!editing || !editing.title.trim()) return;
    const url = editing.id ? `/api/docs/${editing.id}` : `/api/projects/${projectId}/docs`;
    const method = editing.id ? "PATCH" : "POST";
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: sub, title: editing.title, content: editing.content, ...(editing.id ? {} : { app: app || undefined }) }) });
    if (res.ok) { const d: Doc = await res.json(); await load(); setEditing(null); setSel({ type: "doc", id: d.id }); toast("Saved", "success"); }
    else toast("could not save", "error");
  }
  async function delDoc(id: string) { await fetch(`/api/docs/${id}`, { method: "DELETE" }); setSel(null); load(); }

  const mine = docs.filter((d) => d.kind === sub);
  const selectedDoc = sel?.type === "doc" ? docs.find((d) => d.id === sel.id) : null;

  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="docs" />
      <div style={{ display: "flex", gap: ".4rem", marginBottom: "1rem" }}>
        <button className={`btn ${sub === "dev" ? "btn-accent" : ""}`} onClick={() => setSub("dev")}><Code2 size={15} /> Developer</button>
        <button className={`btn ${sub === "user" ? "btn-accent" : ""}`} onClick={() => setSub("user")}><Users size={15} /> User documentation</button>
      </div>

      {/* Undocumented folders: a NOTICE, not the page. Listing 30 long paths pushed the
          actual docs below the fold, so it stays one line until asked to expand. */}
      {sub === "dev" && index.undocumentedDirs.length > 0 && (
        <div className="card" style={{ padding: ".6rem .85rem", marginBottom: "1rem", borderLeft: "3px solid var(--warn)" }}>
          <button onClick={() => setShowGaps((v) => !v)}
            style={{ display: "flex", alignItems: "center", gap: ".45rem", width: "100%", padding: 0, border: "none", background: "transparent", cursor: "pointer", fontWeight: 600, fontSize: ".85rem", color: "var(--ink)", textAlign: "left" }}>
            <TriangleAlert size={15} color="var(--warn)" style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0 }}>{index.undocumentedDirs.length} folders have code but no README.md</span>
            <span className="muted" style={{ fontSize: ".72rem", fontWeight: 500 }}>{showGaps ? "hide" : "show"}</span>
            {showGaps ? <ChevronUp size={14} className="muted" /> : <ChevronDown size={14} className="muted" />}
          </button>
          {showGaps && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: ".3rem", marginTop: ".55rem", maxHeight: 190, overflowY: "auto" }}>
              {index.undocumentedDirs.map((d) => (
                <span key={d} className="chip" title={d} style={{ fontFamily: "ui-monospace, monospace", fontSize: ".68rem", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* >>> minWidth:0 on BOTH columns is load-bearing. A grid/flex child defaults to
          min-width:auto, so the long repo paths in the file list refused to shrink, blew
          the sidebar past its track, and the content pane rendered over the top of it
          (the overlap + clipped paths). Every row below also gets minWidth:0 for the
          same reason — that's what lets the ellipsis actually apply. */}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(240px, 300px) minmax(0, 1fr)", gap: "1rem", alignItems: "start" }}>
        {/* list pane */}
        <div style={{ display: "grid", gap: ".9rem", minWidth: 0 }}>
          {sub === "dev" && index.files.length > 0 && (
            <div>
              <div className="muted" style={{ fontSize: ".72rem", fontWeight: 600, marginBottom: ".3rem" }}>From the codebase ({index.files.length})</div>
              <div className="card" style={{ padding: ".3rem", maxHeight: 300, overflowY: "auto", overflowX: "hidden" }}>
                {index.files.map((f) => {
                  // The file NAME identifies the doc; the folder is context. Showing the
                  // raw path just clipped everything that mattered off the right edge.
                  const cut = f.lastIndexOf("/");
                  const name = cut < 0 ? f : f.slice(cut + 1);
                  const dir = cut < 0 ? "" : f.slice(0, cut);
                  return (
                    <div key={f} onClick={() => openFile(f)} title={f}
                      style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".3rem .4rem", borderRadius: 5, cursor: "pointer", minWidth: 0, background: sel?.type === "file" && sel.path === f ? "var(--sunken)" : undefined }}>
                      <FolderTree size={12} className="muted" style={{ flexShrink: 0 }} />
                      <span style={{ minWidth: 0, display: "grid" }}>
                        <span style={{ fontSize: ".76rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                        {dir && <span className="muted" style={{ fontSize: ".64rem", direction: "rtl", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{dir}</span>}
                      </span>
                    </div>
                  );
                })}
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
                  <FileText size={13} color="var(--accent)" style={{ flexShrink: 0 }} /> <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.title}</span>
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
              <MarkdownEditor value={editing.content} onChange={(content) => setEditing({ ...editing, content })} minHeight={360} placeholder="# Heading&#10;Markdown content…  press / for blocks" />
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
