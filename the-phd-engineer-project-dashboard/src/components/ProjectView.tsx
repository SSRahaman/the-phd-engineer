"use client";
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  GitBranch, GitFork, Globe, RefreshCw, HardDrive, FileCode2, Waypoints, Boxes,
  ListTodo, Bug, Brain, Map, Plus, Trash2, Check, ExternalLink, ClipboardList, ScrollText, FolderTree, FileText,
} from "lucide-react";
import { Palette, Package } from "lucide-react";
import { DirBubble } from "./DirBubble";
import { MarkdownEditor } from "./MarkdownEditor";
import { humanBytes } from "@/lib/fmt";
import { RaiseItem } from "./RaiseItem";
import { AssetsTab } from "./AssetsTab";
import { StackTab } from "./StackTab";
import { StructureTab } from "./StructureTab";
import { DocsTab } from "./DocsTab";
import { GitTab } from "./GitTab";
import { toast } from "./Toaster";
import { renderMarkdown } from "@/lib/markdown";
import { fmtTs } from "@/lib/fmt";

/*
  The project "brain" page — tabs over one project. The board is AI-managed
  elsewhere; here a human sees the codebase (tech, size, dir bubble, features),
  raises tasks & issues, keeps project memory, and plans the roadmap.
  >>> RULE: the feature↔dir map + tech + size come from the INDEXER (automation).
  The "Re-index" button re-runs it; nothing here hand-edits that map.
*/

type Tech = { name: string; url: string | null; kind: string };
type Feature = { name: string; tag: string; dirs: string[] };
type DirNode = { name: string; path: string; size: number; files: number; children: DirNode[] };
type DepGraph = { nodes: { feature: string; tag: string; files: number; size: number }[]; edges: { from: string; to: string; weight: number }[]; sourceFiles: number } | null;
type Lib = { name: string; version: string; kind: string; url: string | null; source: string; dev: boolean };
type StructDoc = { summary: string; groups: { name: string; color: string; summary: string; nodes: { path: string; label: string; purpose: string }[] }[]; generatedAt: string; by: string } | null;
interface Project {
  id: string; name: string; slug: string; rootPath: string | null; description: string | null;
  githubUrl: string | null; gitlabUrl: string | null; homepage: string | null; setupGuide: string | null;
  aiPhilosophy: string | null; uiPhilosophy: string | null; brandColor: string | null; logoAssetId: string | null;
  palette: { name: string; color: string }[]; structure: StructDoc;
  sizeBytes: number | null; fileCount: number | null; indexedAt: string | null;
  techStack: Tech[]; dirTree: DirNode | null; features: Feature[]; libraries: Lib[]; depGraph: DepGraph; depFlowId: string | null;
  docs: { files: string[]; undocumentedDirs: string[] };
}
type JobState = { phase: string; scanned: number; total: number } | null;
interface Item { id: string; ref: string; kind: "task" | "issue"; status: string; title: string; body: string | null; dirRef: string | null; createdAt: string }
interface Memory { id: string; content: string; author: string; createdAt: string }
interface Roadmap { id: string; title: string; detail: string | null; status: string; createdAt: string }
interface Log { id: string; actor: string; action: string; createdAt: string }
interface Sop { id: string; position: number; text: string; dirRef: string | null; skillRef: string | null }

const TABS = [
  { id: "overview", label: "Overview", icon: Boxes },
  { id: "sop", label: "SOP", icon: ClipboardList },
  { id: "bubble", label: "Dir bubble", icon: HardDrive },
  { id: "structure", label: "Structure", icon: Boxes },
  { id: "features", label: "Features", icon: Waypoints },
  { id: "stack", label: "Stack", icon: Package },
  { id: "git", label: "Git", icon: GitBranch },
  { id: "tasks", label: "Tasks", icon: ListTodo },
  { id: "issues", label: "Issues", icon: Bug },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "docs", label: "Docs", icon: FileText },
  { id: "assets", label: "Assets", icon: Palette },
  { id: "roadmap", label: "Roadmap", icon: Map },
  { id: "log", label: "AI log", icon: ScrollText },
] as const;

export function ProjectView({ project: p0, items: i0, memory: m0, roadmap: r0, sop: s0, log: l0 }: { project: Project; items: Item[]; memory: Memory[]; roadmap: Roadmap[]; sop: Sop[]; log: Log[] }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("overview");
  const [p, setP] = useState(p0);
  const [items, setItems] = useState(i0);
  const [memory, setMemory] = useState(m0);
  const [roadmap, setRoadmap] = useState(r0);
  const [sop, setSop] = useState(s0);
  const [log] = useState(l0);
  const [indexing, setIndexing] = useState(false);
  const [job, setJob] = useState<JobState>(null);
  const router = useRouter();

  async function reindex() {
    if (!p.rootPath) { toast("Set a root path in Overview first.", "warning"); return; }
    setIndexing(true); setJob({ phase: "starting", scanned: 0, total: 0 });
    const start = await fetch(`/api/projects/${p.id}/index`, { method: "POST" });
    if (!start.ok) { setIndexing(false); setJob(null); toast((await start.json().catch(() => ({}))).error || "indexing failed to start", "error"); return; }
    // poll the background job for progress, then refresh the project when done
    const poll = async () => {
      const j = await fetch(`/api/projects/${p.id}/index`).then((r) => r.json()).catch(() => ({ status: "failed" }));
      if (j.status === "running") { setJob({ phase: j.phase, scanned: j.scanned, total: j.total }); setTimeout(poll, 800); }
      else if (j.status === "done") { const pr = await fetch(`/api/projects/${p.id}`); if (pr.ok) setP(await pr.json()); setIndexing(false); setJob(null); toast("Indexed — dependency map updated.", "success"); }
      else { setIndexing(false); setJob(null); toast(j.error || "indexing failed", "error"); }
    };
    setTimeout(poll, 700);
  }

  // Let the right-click "Re-index this project" action drive reindex from anywhere.
  const reindexRef = useRef(reindex); reindexRef.current = reindex;
  useEffect(() => {
    const h = () => reindexRef.current();
    window.addEventListener("phd-reindex", h);
    return () => window.removeEventListener("phd-reindex", h);
  }, []);

  return (
    <div>
      {indexing && job && (
        <div className="card" style={{ padding: ".55rem .8rem", marginBottom: ".9rem", display: "flex", alignItems: "center", gap: ".6rem", borderColor: "var(--accent)" }}>
          <RefreshCw size={15} className="spin" color="var(--accent)" />
          <span style={{ fontSize: ".85rem" }}>Indexing — {job.phase}{job.total ? ` (${job.scanned.toLocaleString()}/${job.total.toLocaleString()} files)` : ""}…</span>
        </div>
      )}
      <nav style={{ display: "flex", gap: ".25rem", flexWrap: "wrap", borderBottom: "1px solid var(--line)", marginBottom: "1.25rem" }}>
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)} className="btn btn-ghost"
            style={{ borderRadius: 0, borderBottom: tab === id ? "2px solid var(--accent)" : "2px solid transparent", color: tab === id ? "var(--ink)" : "var(--muted)", fontWeight: tab === id ? 650 : 500 }}>
            <Icon size={15} /> {label}
            {id === "tasks" && items.some((i) => i.kind === "task" && i.status === "open") && <span className="chip">{items.filter((i) => i.kind === "task" && i.status === "open").length}</span>}
            {id === "issues" && items.some((i) => i.kind === "issue" && i.status === "open") && <span className="chip">{items.filter((i) => i.kind === "issue" && i.status === "open").length}</span>}
          </button>
        ))}
      </nav>

      {tab === "overview" && <Overview p={p} setP={setP} reindex={reindex} indexing={indexing} />}
      {tab === "sop" && <SopTab projectId={p.id} sop={sop} setSop={setSop} />}
      {tab === "bubble" && (p.dirTree ? <DirBubble tree={p.dirTree} /> : <EmptyIndex reindex={reindex} indexing={indexing} rootPath={p.rootPath} />)}
      {tab === "structure" && <StructureTab projectId={p.id} structure={p.structure} features={p.features} onStructure={(s) => setP({ ...p, structure: s })} />}
      {tab === "features" && <Features p={p} reindex={reindex} indexing={indexing} />}
      {tab === "stack" && <StackTab projectId={p.id} libraries={p.libraries} />}
      {tab === "git" && <GitTab projectId={p.id} />}
      {tab === "tasks" && <Items kind="task" projectId={p.id} items={items} setItems={setItems} />}
      {tab === "issues" && <Items kind="issue" projectId={p.id} items={items} setItems={setItems} />}
      {tab === "memory" && <MemoryTab projectId={p.id} memory={memory} setMemory={setMemory} />}
      {tab === "docs" && <DocsTab projectId={p.id} docsIndex={p.docs} />}
      {tab === "assets" && <AssetsTab projectId={p.id} logoAssetId={p.logoAssetId} features={p.features} palette={p.palette} onLogo={(id) => setP({ ...p, logoAssetId: id })} onPalette={(pal) => setP({ ...p, palette: pal })} />}
      {tab === "roadmap" && <RoadmapTab projectId={p.id} roadmap={roadmap} setRoadmap={setRoadmap} />}
      {tab === "log" && <LogTab log={log} />}
    </div>
  );
}

function Overview({ p, setP, reindex, indexing }: { p: Project; setP: (p: Project) => void; reindex: () => void; indexing: boolean }) {
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ rootPath: p.rootPath || "", githubUrl: p.githubUrl || "", gitlabUrl: p.gitlabUrl || "", homepage: p.homepage || "", description: p.description || "", setupGuide: p.setupGuide || "", aiPhilosophy: p.aiPhilosophy || "", uiPhilosophy: p.uiPhilosophy || "", brandColor: p.brandColor || "" });
  async function save() {
    const res = await fetch(`/api/projects/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(form) });
    if (res.ok) { setP(await res.json()); setEdit(false); }
  }
  return (
    <div style={{ display: "grid", gap: "1rem", gridTemplateColumns: "1fr 1fr" }}>
      <div className="card" style={{ padding: "1rem", gridColumn: "1 / -1" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".6rem" }}>
          <strong>Repository & setup</strong>
          <div style={{ display: "flex", gap: ".4rem" }}>
            <button className="btn" onClick={reindex} disabled={indexing}><RefreshCw size={14} className={indexing ? "spin" : ""} /> {indexing ? "Indexing…" : "Re-index"}</button>
            <button className="btn" onClick={() => setEdit(!edit)}>{edit ? "Cancel" : "Edit"}</button>
          </div>
        </div>
        {edit ? (
          <div style={{ display: "grid", gap: ".5rem" }}>
            {([["rootPath", "Codebase root path (what the indexer walks)"], ["githubUrl", "GitHub URL"], ["gitlabUrl", "GitLab URL"], ["homepage", "Homepage"], ["description", "Description"]] as const).map(([k, ph]) => (
              <input key={k} className="input" placeholder={ph} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            ))}
            <textarea className="input" placeholder="How to set up (markdown)…" rows={3} value={form.setupGuide} onChange={(e) => setForm({ ...form, setupGuide: e.target.value })} />
            <label className="muted" style={{ fontSize: ".78rem", marginTop: ".2rem" }}>Project / AI philosophy (how the AI should work here — markdown)</label>
            <textarea className="input" placeholder="e.g. Prefer deep modules. Never weaken the storage seam…" rows={3} value={form.aiPhilosophy} onChange={(e) => setForm({ ...form, aiPhilosophy: e.target.value })} />
            <label className="muted" style={{ fontSize: ".78rem" }}>UI philosophy (look & feel — markdown)</label>
            <textarea className="input" placeholder="e.g. Calm, minimalist, animated. Rounded cards…" rows={2} value={form.uiPhilosophy} onChange={(e) => setForm({ ...form, uiPhilosophy: e.target.value })} />
            <label className="muted" style={{ fontSize: ".78rem", display: "flex", alignItems: "center", gap: ".5rem" }}>
              Brand colour
              <input type="color" value={form.brandColor || "#4f46e5"} onChange={(e) => setForm({ ...form, brandColor: e.target.value })} style={{ width: 40, height: 26, border: 0, background: "none", cursor: "pointer" }} />
              <input className="input" style={{ width: 110, padding: ".3rem .5rem" }} placeholder="#4f46e5" value={form.brandColor} onChange={(e) => setForm({ ...form, brandColor: e.target.value })} />
            </label>
            <button className="btn btn-accent" onClick={save} style={{ justifySelf: "start" }}><Check size={14} /> Save</button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: ".4rem", fontSize: ".88rem" }}>
            {p.rootPath ? <Row icon={FileCode2} label="Root"><code>{p.rootPath}</code></Row> : <span className="muted">No root path set — add one to enable indexing, the bubble, and features.</span>}
            {p.githubUrl && <Row icon={GitBranch} label="GitHub"><a href={p.githubUrl} target="_blank" rel="noreferrer">{p.githubUrl} <ExternalLink size={11} /></a></Row>}
            {p.gitlabUrl && <Row icon={GitFork} label="GitLab"><a href={p.gitlabUrl} target="_blank" rel="noreferrer">{p.gitlabUrl} <ExternalLink size={11} /></a></Row>}
            {p.homepage && <Row icon={Globe} label="Home"><a href={p.homepage} target="_blank" rel="noreferrer">{p.homepage}</a></Row>}
            {p.description && <p className="muted">{p.description}</p>}
            <p className="muted" style={{ fontSize: ".76rem", marginTop: ".3rem" }}>Authenticated GitHub/GitLab push · pull · PR · merge arrives in a later pass (Git integration).</p>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: "1rem" }}>
        <strong>Size</strong>
        <div style={{ fontSize: "1.8rem", fontWeight: 700, marginTop: ".3rem" }}>{p.sizeBytes != null ? humanBytes(p.sizeBytes) : "—"}</div>
        <div className="muted" style={{ fontSize: ".8rem" }}>{p.fileCount != null ? `${p.fileCount.toLocaleString()} files` : "not indexed yet"}{p.indexedAt ? ` · indexed ${new Date(p.indexedAt).toLocaleDateString()}` : ""}</div>
      </div>

      <div className="card" style={{ padding: "1rem" }}>
        <strong>Tech stack</strong>
        <div style={{ display: "flex", flexWrap: "wrap", gap: ".4rem", marginTop: ".5rem" }}>
          {p.techStack.length === 0 ? <span className="muted" style={{ fontSize: ".82rem" }}>Re-index to detect.</span> :
            p.techStack.map((t) => (
              <a key={t.name} href={t.url || "#"} target="_blank" rel="noreferrer" className="chip" style={{ cursor: t.url ? "pointer" : "default" }}>{t.name}{t.url && <ExternalLink size={10} />}</a>
            ))}
        </div>
      </div>

      {p.setupGuide && (
        <div className="card" style={{ padding: "1rem", gridColumn: "1 / -1" }}>
          <strong>How to set up</strong>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: ".82rem", marginTop: ".5rem", fontFamily: "ui-monospace, monospace", color: "var(--muted)" }}>{p.setupGuide}</pre>
        </div>
      )}

      {(p.aiPhilosophy || p.uiPhilosophy || p.brandColor || p.palette.length > 0) && (
        <div className="card" style={{ padding: "1rem", gridColumn: "1 / -1", borderLeft: p.brandColor ? `3px solid ${p.brandColor}` : undefined }}>
          <strong>Philosophy</strong>
          {p.brandColor && <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginTop: ".4rem", fontSize: ".82rem" }}><span style={{ width: 16, height: 16, borderRadius: 4, background: p.brandColor, border: "1px solid var(--line)" }} /> <code>{p.brandColor}</code> <span className="muted">brand colour</span></div>}
          {p.palette.length > 0 && <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap", marginTop: ".4rem" }}>{p.palette.map((c, i) => <span key={i} title={`${c.name} ${c.color}`} style={{ width: 20, height: 20, borderRadius: 4, background: c.color, border: "1px solid var(--line)" }} />)}</div>}
          {p.aiPhilosophy && <div style={{ marginTop: ".6rem" }}><div className="muted" style={{ fontSize: ".74rem" }}>Project / AI</div><div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(p.aiPhilosophy) }} /></div>}
          {p.uiPhilosophy && <div style={{ marginTop: ".6rem" }}><div className="muted" style={{ fontSize: ".74rem" }}>UI</div><div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(p.uiPhilosophy) }} /></div>}
        </div>
      )}
    </div>
  );
}
function Row({ icon: Icon, label, children }: { icon: React.ComponentType<{ size?: number }>; label: string; children: React.ReactNode }) {
  return <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}><Icon size={14} /> <span className="muted" style={{ width: 60 }}>{label}</span> {children}</div>;
}

function EmptyIndex({ reindex, indexing, rootPath }: { reindex: () => void; indexing: boolean; rootPath: string | null }) {
  return (
    <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
      <HardDrive size={26} color="var(--muted)" />
      <p className="muted" style={{ margin: ".5rem 0" }}>{rootPath ? "Not indexed yet." : "Set a root path in Overview, then index."}</p>
      {rootPath && <button className="btn btn-accent" onClick={reindex} disabled={indexing}><RefreshCw size={14} /> {indexing ? "Indexing…" : "Index now"}</button>}
    </div>
  );
}

function Features({ p, reindex, indexing }: { p: Project; reindex: () => void; indexing: boolean }) {
  const router = useRouter();
  const g = p.depGraph;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".5rem" }}>
        <p className="muted" style={{ fontSize: ".82rem" }}>Auto-mapped by the indexer — each feature links to its directories.</p>
        <div style={{ display: "flex", gap: ".4rem" }}>
          <button className="btn" onClick={reindex} disabled={indexing}><RefreshCw size={14} className={indexing ? "spin" : ""} /> Re-index</button>
          {p.depFlowId && <button className="btn btn-accent" onClick={() => router.push(`/flow/${p.depFlowId}`)}><Waypoints size={14} /> Dependency map</button>}
        </div>
      </div>
      {g && (
        <div className="muted" style={{ fontSize: ".78rem", marginBottom: ".75rem" }}>
          Dependency graph: <strong>{g.nodes.length}</strong> features · <strong>{g.edges.length}</strong> links · from <strong>{g.sourceFiles.toLocaleString()}</strong> parsed source files.
        </div>
      )}
      {p.features.length === 0 ? <p className="muted">No features mapped yet — re-index (needs a root path).</p> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: ".75rem" }}>
          {p.features.map((f) => (
            <div key={f.name} className="card" style={{ padding: ".75rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{f.name}</strong><span className="chip">{f.tag}</span>
              </div>
              {f.dirs.map((d) => <div key={d} className="muted" style={{ fontSize: ".74rem", fontFamily: "ui-monospace, monospace", marginTop: ".3rem", wordBreak: "break-all" }}>{d}</div>)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Items({ kind, projectId, items, setItems }: { kind: "task" | "issue"; projectId: string; items: Item[]; setItems: (u: (p: Item[]) => Item[]) => void }) {
  const [open, setOpen] = useState(false);
  const mine = items.filter((i) => i.kind === kind);
  const closedStatus = kind === "issue" ? "resolved" : "closed";
  async function setStatus(id: string, status: string) {
    const res = await fetch(`/api/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
    if (res.ok) { const it: Item = await res.json(); setItems((p) => p.map((x) => x.id === id ? it : x)); }
  }
  async function remove(id: string) { await fetch(`/api/items/${id}`, { method: "DELETE" }); setItems((p) => p.filter((x) => x.id !== id)); }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".75rem" }}>
        <div className="muted" style={{ fontSize: ".82rem" }}>
          {mine.filter((i) => i.status === "open").length} open · {mine.filter((i) => i.status === closedStatus).length} {closedStatus}
        </div>
        <button className="btn btn-accent" onClick={() => setOpen(!open)}><Plus size={14} /> Raise {kind}</button>
      </div>
      {open && (
        <div className="card" style={{ padding: ".85rem", marginBottom: ".75rem" }}>
          <RaiseItem presetProjectId={projectId} onCreated={(it) => { setItems((p) => [it as Item, ...p]); setOpen(false); }} />
        </div>
      )}
      <div style={{ display: "grid", gap: ".5rem" }}>
        {mine.length === 0 ? <p className="muted">Nothing yet.</p> : mine.map((it) => (
          <div key={it.id} className="card" style={{ padding: ".65rem .75rem", opacity: it.status === "open" ? 1 : 0.6 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: ".5rem" }}>
              <span className="chip" style={{ background: it.status === "open" ? "color-mix(in srgb, var(--warn) 16%, transparent)" : "color-mix(in srgb, var(--ok) 16%, transparent)", color: it.status === "open" ? "var(--warn)" : "var(--ok)" }}>{it.status}</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 550, fontSize: ".9rem" }}>
                  <span className="muted" style={{ fontFamily: "ui-monospace, monospace", fontSize: ".76rem", marginRight: ".4rem" }}>#{it.ref}</span>{it.title}
                </div>
                {it.dirRef && <span className="chip" style={{ marginTop: ".3rem" }}><FolderTree size={11} /> {it.dirRef}</span>}
                {it.body && <div className="phd-rich muted" style={{ fontSize: ".82rem", marginTop: ".3rem" }} dangerouslySetInnerHTML={{ __html: it.body }} />}
              </div>
              {it.status === "open"
                ? <button className="btn btn-ghost" title={`Mark ${closedStatus}`} onClick={() => setStatus(it.id, closedStatus)}><Check size={15} color="var(--ok)" /></button>
                : <button className="btn btn-ghost" title="Reopen" onClick={() => setStatus(it.id, "open")}><RefreshCw size={14} /></button>}
              <button className="btn btn-ghost" onClick={() => remove(it.id)}><Trash2 size={14} color="var(--danger)" /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MemoryTab({ projectId, memory, setMemory }: { projectId: string; memory: Memory[]; setMemory: (u: (p: Memory[]) => Memory[]) => void }) {
  const [content, setContent] = useState("");
  async function add() {
    if (!content.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/memory`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: content.trim() }) });
    if (res.ok) { const m: Memory = await res.json(); setMemory((p) => [m, ...p]); setContent(""); }
  }
  async function remove(id: string) { await fetch(`/api/memory/${id}`, { method: "DELETE" }); setMemory((p) => p.filter((x) => x.id !== id)); }
  return (
    <div>
      <p className="muted" style={{ fontSize: ".82rem", marginBottom: ".6rem" }}>Durable project memory — non-obvious facts you or Claude should not forget. <strong>Markdown is supported</strong> and rendered.</p>
      <div className="card" style={{ padding: ".75rem", marginBottom: ".75rem", display: "grid", gap: ".5rem" }}>
        <MarkdownEditor value={content} onChange={setContent} minHeight={200} placeholder="Remember that…  press / for blocks (markdown supported)" />
        <button className="btn btn-accent" onClick={add} style={{ justifySelf: "start" }}><Plus size={14} /> Remember</button>
      </div>
      <div style={{ display: "grid", gap: ".5rem" }}>
        {memory.length === 0 ? <p className="muted">No memory yet.</p> : memory.map((m) => (
          <div key={m.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", gap: ".55rem", alignItems: "flex-start" }}>
            <Brain size={15} color="var(--accent)" style={{ marginTop: 2, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="phd-rich" style={{ fontSize: ".86rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }} />
              <div className="muted" style={{ fontSize: ".7rem", marginTop: ".4rem" }}>{m.author} · {fmtTs(m.createdAt)}</div>
            </div>
            <button className="btn btn-ghost" onClick={() => remove(m.id)}><Trash2 size={14} color="var(--danger)" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

function RoadmapTab({ projectId, roadmap, setRoadmap }: { projectId: string; roadmap: Roadmap[]; setRoadmap: (u: (p: Roadmap[]) => Roadmap[]) => void }) {
  const [title, setTitle] = useState("");
  const cols: { id: string; label: string }[] = [{ id: "planned", label: "Planned" }, { id: "in_progress", label: "In progress" }, { id: "done", label: "Done" }];
  async function add() {
    if (!title.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/roadmap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: title.trim() }) });
    if (res.ok) { const r: Roadmap = await res.json(); setRoadmap((p) => [...p, r]); setTitle(""); }
  }
  async function move(id: string, status: string) {
    await fetch(`/api/roadmap/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
    setRoadmap((p) => p.map((x) => x.id === id ? { ...x, status } : x));
  }
  async function remove(id: string) { await fetch(`/api/roadmap/${id}`, { method: "DELETE" }); setRoadmap((p) => p.filter((x) => x.id !== id)); }
  return (
    <div>
      <div className="card" style={{ padding: ".6rem .75rem", marginBottom: ".9rem", display: "flex", gap: ".5rem" }}>
        <input className="input" placeholder="Add a roadmap item / upcoming feature…" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="btn btn-accent" onClick={add}><Plus size={14} /> Add</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: ".75rem" }}>
        {cols.map((c) => (
          <div key={c.id} className="card" style={{ padding: ".6rem" }}>
            <div style={{ fontWeight: 650, marginBottom: ".5rem" }}>{c.label} <span className="muted">{roadmap.filter((r) => r.status === c.id).length}</span></div>
            <div style={{ display: "grid", gap: ".4rem" }}>
              {roadmap.filter((r) => r.status === c.id).map((r) => (
                <div key={r.id} className="card" style={{ padding: ".5rem .6rem" }}>
                  <div style={{ fontSize: ".85rem" }}>{r.title}</div>
                  <div style={{ display: "flex", gap: ".25rem", marginTop: ".35rem" }}>
                    {cols.filter((x) => x.id !== c.id).map((x) => <button key={x.id} className="btn btn-ghost" style={{ padding: ".15rem .4rem", fontSize: ".7rem" }} onClick={() => move(r.id, x.id)}>→ {x.label}</button>)}
                    <button className="btn btn-ghost" style={{ padding: ".15rem .3rem", marginLeft: "auto" }} onClick={() => remove(r.id)}><Trash2 size={12} color="var(--danger)" /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SopTab({ projectId, sop, setSop }: { projectId: string; sop: Sop[]; setSop: (u: (p: Sop[]) => Sop[]) => void }) {
  const [text, setText] = useState(""); const [dirRef, setDirRef] = useState(""); const [skillRef, setSkillRef] = useState("");
  async function add() {
    if (!text.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/sop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.trim(), dirRef: dirRef.trim() || undefined, skillRef: skillRef.trim() || undefined }) });
    if (res.ok) { const s: Sop = await res.json(); setSop((p) => [...p, s]); setText(""); setDirRef(""); setSkillRef(""); }
  }
  async function remove(id: string) { await fetch(`/api/sop/${id}`, { method: "DELETE" }); setSop((p) => p.filter((x) => x.id !== id)); }
  return (
    <div>
      <div className="card" style={{ padding: ".85rem", marginBottom: "1rem", borderColor: "var(--accent)" }}>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center", fontWeight: 650 }}><ClipboardList size={16} color="var(--accent)" /> Read this before touching the code</div>
        <p className="muted" style={{ fontSize: ".8rem", marginTop: ".3rem" }}>The PhD-engineer Phase-1 discipline for THIS project — numbered steps, the directories they touch, and the skills needed.</p>
      </div>
      <div style={{ display: "grid", gap: ".5rem" }}>
        {sop.length === 0 ? <p className="muted">No SOP yet — add the first step below.</p> : sop.map((s, i) => (
          <div key={s.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", gap: ".7rem", alignItems: "flex-start" }}>
            <span style={{ fontWeight: 700, color: "var(--accent)", minWidth: 30 }}>#{i + 1}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="phd-rich" style={{ fontSize: ".9rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(s.text) }} />
              <div style={{ display: "flex", gap: ".4rem", marginTop: ".4rem", flexWrap: "wrap" }}>
                {s.dirRef && <span className="chip"><FolderTree size={11} /> {s.dirRef}</span>}
                {s.skillRef && <span className="chip">skill: {s.skillRef}</span>}
              </div>
            </div>
            <button className="btn btn-ghost" onClick={() => remove(s.id)}><Trash2 size={14} color="var(--danger)" /></button>
          </div>
        ))}
      </div>
      <div className="card" style={{ padding: ".75rem", marginTop: "1rem", display: "grid", gap: ".5rem" }}>
        <MarkdownEditor value={text} onChange={setText} minHeight={180} placeholder="Step — e.g. 'Read the storage seam before adding a backend'  ·  press / for blocks" />
        <div style={{ display: "flex", gap: ".5rem" }}>
          <input className="input" placeholder="dir ref (optional) — e.g. src/lib/store" value={dirRef} onChange={(e) => setDirRef(e.target.value)} />
          <input className="input" placeholder="skill (optional) — e.g. the-phd-engineer" value={skillRef} onChange={(e) => setSkillRef(e.target.value)} />
        </div>
        <button className="btn btn-accent" onClick={add} style={{ justifySelf: "start" }}><Plus size={14} /> Add step</button>
      </div>
    </div>
  );
}

function LogTab({ log }: { log: Log[] }) {
  return (
    <div>
      <p className="muted" style={{ fontSize: ".82rem", marginBottom: ".75rem" }}>What Claude (and you) did on this project — newest first. Entries render <strong>rich text / markdown</strong> (any language).</p>
      {log.length === 0 ? <p className="muted">No activity logged yet.</p> : (
        <div style={{ display: "grid", gap: ".4rem" }}>
          {log.map((e) => (
            <div key={e.id} className="card" style={{ padding: ".6rem .8rem" }}>
              <div style={{ display: "flex", gap: ".5rem", alignItems: "center", marginBottom: ".3rem" }}>
                <span className="chip" style={{ background: e.actor === "ai" ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "var(--sunken)", color: e.actor === "ai" ? "var(--accent)" : "var(--muted)" }}>{e.actor === "ai" ? "Claude" : e.actor}</span>
                <span className="muted" style={{ fontSize: ".72rem", marginLeft: "auto", whiteSpace: "nowrap" }}>{fmtTs(e.createdAt)}</span>
              </div>
              <div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(e.action) }} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
