"use client";
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  GitBranch, GitFork, Globe, RefreshCw, HardDrive, FileCode2, Waypoints, Boxes,
  ListTodo, Bug, Brain, Map, Plus, Trash2, Check, ExternalLink, ClipboardList, MessageSquareQuote, ScrollText, FolderTree, FileText, RotateCcw, AlertTriangle, KeyRound, Bot, Server, Lightbulb,
} from "lucide-react";
import { Palette, Package, Pencil, NotebookPen } from "lucide-react";
import { DirBubble } from "./DirBubble";
import { MarkdownEditor } from "./MarkdownEditor";
import { humanBytes } from "@/lib/fmt";
import { RaiseItem } from "./RaiseItem";
import { AssetsTab } from "./AssetsTab";
import { StackTab } from "./StackTab";
import { StructureTab } from "./StructureTab";
import { MindmapTab } from "./MindmapTab";
import { NotesTab } from "./NotesTab";
import { PromptTab } from "./PromptTab";
import { FolderPicker } from "./FolderPicker";
import { DocsTab } from "./DocsTab";
import { GitTab } from "./GitTab";
import { ClaudeWorkspace } from "./ClaudeWorkspace";
import { FrappeTab } from "./FrappeTab";
import { ConnectionsPanel } from "./ConnectionsPanel";
import { Dropdown } from "./Dropdown";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { toast } from "./Toaster";
import { renderRich } from "@/lib/markdown";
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
  repoUrl: string | null; forgeCredentialId: string | null;
  githubUrl: string | null; gitlabUrl: string | null; homepage: string | null; setupGuide: string | null;
  aiPhilosophy: string | null; uiPhilosophy: string | null; brandColor: string | null; framework: string | null; frappeApp: string | null; benchPath: string | null; groupId: string | null; groupRole: string | null; logoAssetId: string | null;
  palette: { name: string; color: string }[]; structure: StructDoc;
  sizeBytes: number | null; fileCount: number | null; indexedAt: string | null;
  techStack: Tech[]; dirTree: DirNode | null; features: Feature[]; libraries: Lib[]; depGraph: DepGraph; depFlowId: string | null;
  docs: { files: string[]; undocumentedDirs: string[] };
}
type JobState = { phase: string; scanned: number; total: number } | null;
interface Item { id: string; ref: string; kind: "task" | "issue" | "improvement"; status: string; title: string; body: string | null; dirRef: string | null; appRef?: string | null; createdAt: string }
interface Memory { id: string; content: string; author: string; createdAt: string; deletedAt?: string | null }
interface Roadmap { id: string; title: string; detail: string | null; status: string; createdAt: string }
interface Log { id: string; actor: string; action: string; createdAt: string }
interface Sop { id: string; position: number; text: string; dirRef: string | null; skillRef: string | null }

const TABS = [
  { id: "overview", label: "Overview", icon: Boxes },
  { id: "sop", label: "SOP", icon: ClipboardList },
  { id: "prompt", label: "Prompt", icon: MessageSquareQuote },
  { id: "bubble", label: "Dir bubble", icon: HardDrive },
  { id: "structure", label: "Structure", icon: Boxes },
  { id: "mindmap", label: "Mind-maps", icon: Waypoints },
  { id: "features", label: "Features", icon: Waypoints },
  { id: "stack", label: "Stack", icon: Package },
  { id: "frappe", label: "Frappe", icon: Server },
  { id: "git", label: "Git", icon: GitBranch },
  { id: "work", label: "Tasks & Issues", icon: ListTodo },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "docs", label: "Docs", icon: FileText },
  { id: "notes", label: "Notes", icon: NotebookPen },
  { id: "claude", label: ".claude", icon: Bot },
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

  // The Frappe tab is only meaningful for Frappe projects — hide it for everything else (user
  // directive). "Frappe" = framework set to frappe (New → Frappe) OR a bench folder configured, so
  // a bench project can never lose access to its own setup even if the framework field is blank.
  const isFrappe = p.framework === "frappe" || !!p.benchPath;
  const visibleTabs = TABS.filter((t) => t.id !== "frappe" || isFrappe);

  return (
    <div>
      {indexing && job && (
        <div className="card" style={{ padding: ".55rem .8rem", marginBottom: ".9rem", display: "flex", alignItems: "center", gap: ".6rem", borderColor: "var(--accent)" }}>
          <RefreshCw size={15} className="spin" color="var(--accent)" />
          <span style={{ fontSize: ".85rem" }}>Indexing — {job.phase}{job.total ? ` (${job.scanned.toLocaleString()}/${job.total.toLocaleString()} files)` : ""}…</span>
        </div>
      )}
      <nav style={{ display: "flex", gap: ".25rem", flexWrap: "wrap", borderBottom: "1px solid var(--line)", marginBottom: "1.25rem" }}>
        {visibleTabs.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)} className="btn btn-ghost"
            style={{ borderRadius: 0, borderBottom: tab === id ? "2px solid var(--accent)" : "2px solid transparent", color: tab === id ? "var(--ink)" : "var(--muted)", fontWeight: tab === id ? 650 : 500 }}>
            <Icon size={15} /> {label}
            {id === "work" && items.some((i) => i.status === "open") && <span className="chip">{items.filter((i) => i.status === "open").length}</span>}
          </button>
        ))}
      </nav>

      {tab === "overview" && <Overview p={p} setP={setP} reindex={reindex} indexing={indexing} />}
      {tab === "sop" && <SopTab projectId={p.id} sop={sop} setSop={setSop} defaultApp={p.frappeApp} />}
      {tab === "prompt" && <PromptTab projectId={p.id} defaultApp={p.frappeApp} />}
      {tab === "bubble" && (p.dirTree ? <DirBubble tree={p.dirTree} /> : <EmptyIndex reindex={reindex} indexing={indexing} rootPath={p.rootPath} />)}
      {tab === "structure" && <StructureTab projectId={p.id} structure={p.structure} features={p.features} onStructure={(s) => setP({ ...p, structure: s })} />}
      {tab === "mindmap" && <MindmapTab projectId={p.id} depFlowId={p.depFlowId} />}
      {tab === "features" && <Features p={p} reindex={reindex} indexing={indexing} />}
      {tab === "stack" && <StackTab projectId={p.id} libraries={p.libraries} tech={p.techStack} />}
      {tab === "frappe" && <FrappeTab projectId={p.id} framework={p.framework} frappeApp={p.frappeApp} benchPath={p.benchPath} />}
      {tab === "git" && <GitTab projectId={p.id} />}
      {tab === "work" && <Items projectId={p.id} items={items} setItems={setItems} defaultApp={p.frappeApp} />}
      {tab === "memory" && <MemoryTab projectId={p.id} memory={memory} setMemory={setMemory} defaultApp={p.frappeApp} />}
      {tab === "docs" && <DocsTab projectId={p.id} docsIndex={p.docs} defaultApp={p.frappeApp} />}
      {tab === "notes" && <NotesTab projectId={p.id} defaultApp={p.frappeApp} />}
      {tab === "claude" && <ClaudeWorkspace scope="project" projectId={p.id} />}
      {tab === "assets" && <AssetsTab projectId={p.id} logoAssetId={p.logoAssetId} features={p.features} palette={p.palette} onLogo={(id) => setP({ ...p, logoAssetId: id })} onPalette={(pal) => setP({ ...p, palette: pal })} defaultApp={p.frappeApp} />}
      {tab === "roadmap" && <RoadmapTab projectId={p.id} roadmap={roadmap} setRoadmap={setRoadmap} defaultApp={p.frappeApp} />}
      {tab === "log" && <LogTab projectId={p.id} log={log} />}
    </div>
  );
}

function Overview({ p, setP, reindex, indexing }: { p: Project; setP: (p: Project) => void; reindex: () => void; indexing: boolean }) {
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ name: p.name || "", rootPath: p.rootPath || "", repoUrl: p.repoUrl || "", githubUrl: p.githubUrl || "", gitlabUrl: p.gitlabUrl || "", homepage: p.homepage || "", description: p.description || "", setupGuide: p.setupGuide || "", aiPhilosophy: p.aiPhilosophy || "", uiPhilosophy: p.uiPhilosophy || "", brandColor: p.brandColor || "" });
  // Changing the folder is the one edit that can quietly break things: point the project
  // at a different codebase and the file paths on every mind-map node and item's dirRef
  // dangle. So a folder change never rides the plain PATCH — it goes through /remap, which
  // verifies first and refuses a wrong codebase until this panel confirms it (an in-app
  // confirm, matching the house pattern — the app never uses a native dialog).
  const [remapConfirm, setRemapConfirm] = useState<null | { path: string; warning: string; matched: number; checked: number; missing: string[] }>(null);

  // POST /remap: apply on a match; on a different-looking folder, surface the confirm panel.
  async function applyRemap(path: string, force: boolean) {
    const res = await fetch(`/api/projects/${p.id}/remap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(force ? { path, force: true } : { path }) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.needsForce) { setRemapConfirm({ path, warning: data.warning, matched: data.matched, checked: data.checked, missing: data.missing ?? [] }); return; }
    if (!res.ok || !data.applied) { toast(data.error || "Couldn't move the folder — check the path.", "error"); return; }
    setRemapConfirm(null);
    if (data.project) setP(data.project);
    toast(
      data.verdict === "unverified" ? "Folder set — re-index to build the map."
        : `Folder ${force ? "switched" : "re-mapped"} — ${data.matched}/${data.checked} known files found (${data.verdict}). Re-index to refresh the map.`,
      data.verdict === "partial" || data.verdict === "different" ? "warning" : "success");
    setEdit(false);
  }

  const [keyBusy, setKeyBusy] = useState(false);
  // Write (or regenerate) this project's tpe-api-key.json into its folder — for an EXISTING
  // project, not only on create (reported: "not able to find on <folder>").
  async function writeKeyFile() {
    setKeyBusy(true);
    const res = await fetch(`/api/projects/${p.id}/keyfile`, { method: "POST" });
    const d = await res.json().catch(() => ({}));
    setKeyBusy(false);
    if (res.ok && d.ok) toast(`Wrote tpe-api-key.json into the project folder — the AI can read it now.`, "success");
    else toast(d.warning || d.error || "Couldn't write the key file.", "error");
  }

  async function save() {
    // Everything EXCEPT the folder path saves the ordinary way.
    const { rootPath: _path, name: _name, ...rest0 } = form;
    const rest: Record<string, string> = { ...rest0 };
    // Never null out the name — drop it when blank, trim it otherwise (rename support).
    if (form.name.trim()) rest.name = form.name.trim();
    const res = await fetch(`/api/projects/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(rest) });
    if (!res.ok) { toast((await res.json().catch(() => ({}))).error || "Couldn't save.", "error"); return; }
    setP(await res.json());

    const newPath = form.rootPath.trim();
    const oldPath = (p.rootPath || "").trim();
    if (newPath && newPath !== oldPath) { await applyRemap(newPath, false); return; }   // /remap closes the editor, or opens the confirm panel
    if (!newPath && oldPath) { const r = await fetch(`/api/projects/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ rootPath: "" }) }); if (r.ok) setP(await r.json()); }   // clearing the path needs no verification
    setEdit(false);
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
          <div style={{ display: "grid", gap: ".75rem" }}>
            {([
              { k: "name", title: "Project name", help: "Rename this project — must be different from your other projects.", ph: "e.g. Checkout Service" },
              { k: "rootPath", title: "Where your code lives on this computer", help: "The folder the app reads to understand your project (used for the map, files, and Git).", ph: "/Users/you/code/my-app" },
              { k: "repoUrl", title: "Repository link", help: "Where the app pushes your code and opens pull requests.", ph: "https://github.com/you/repo" },
              { k: "githubUrl", title: "GitHub page (optional)", help: "", ph: "https://github.com/you/repo" },
              { k: "gitlabUrl", title: "GitLab page (optional)", help: "", ph: "https://gitlab.com/you/repo" },
              { k: "homepage", title: "Website / live link (optional)", help: "", ph: "https://myproject.com" },
              { k: "description", title: "What is this project?", help: "One short sentence in plain words.", ph: "e.g. A checkout service for our online store." },
            ] as const).map(({ k, title, help, ph }) => (
              <label key={k} style={{ display: "grid", gap: ".22rem" }}>
                <span style={{ fontSize: ".82rem", fontWeight: 550 }}>{title}</span>
                {help && <span className="muted" style={{ fontSize: ".73rem" }}>{help}</span>}
                {k === "rootPath"
                  ? <FolderPicker value={form[k]} onChange={(v) => setForm({ ...form, rootPath: v })} placeholder={ph} />
                  : <input className="input" placeholder={ph} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
              </label>
            ))}
            <label style={{ display: "grid", gap: ".22rem" }}>
              <span style={{ fontSize: ".82rem", fontWeight: 550 }}>How to set it up (steps)</span>
              <span className="muted" style={{ fontSize: ".73rem" }}>Plain steps a teammate can follow to run it. You can use Markdown.</span>
              <textarea className="input" placeholder={"1. Install what it needs\n2. Copy the example settings file\n3. Start it"} rows={3} value={form.setupGuide} onChange={(e) => setForm({ ...form, setupGuide: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: ".22rem" }}>
              <span style={{ fontSize: ".82rem", fontWeight: 550 }}>How should the AI work on this project?</span>
              <span className="muted" style={{ fontSize: ".73rem" }}>Rules and preferences for Claude — your engineering style. You can use Markdown.</span>
              <textarea className="input" placeholder="e.g. Prefer small, well-named functions. Always add a test for money-handling code." rows={3} value={form.aiPhilosophy} onChange={(e) => setForm({ ...form, aiPhilosophy: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: ".22rem" }}>
              <span style={{ fontSize: ".82rem", fontWeight: 550 }}>How should it look &amp; feel?</span>
              <span className="muted" style={{ fontSize: ".73rem" }}>Your design direction — colours, spacing, motion. You can use Markdown.</span>
              <textarea className="input" placeholder="e.g. Calm and minimal. Rounded cards, gentle animations, lots of whitespace." rows={2} value={form.uiPhilosophy} onChange={(e) => setForm({ ...form, uiPhilosophy: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: ".22rem" }}>
              <span style={{ fontSize: ".82rem", fontWeight: 550 }}>Brand colour</span>
              <span className="muted" style={{ fontSize: ".73rem" }}>The main colour for this project — pick one or paste a hex code.</span>
              <span style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
                <input type="color" value={form.brandColor || "#4f46e5"} onChange={(e) => setForm({ ...form, brandColor: e.target.value })} style={{ width: 40, height: 30, border: 0, background: "none", cursor: "pointer" }} />
                <input className="input" style={{ width: 130, padding: ".3rem .5rem" }} placeholder="#4f46e5" value={form.brandColor} onChange={(e) => setForm({ ...form, brandColor: e.target.value })} />
              </span>
            </label>
            <button className="btn btn-accent" onClick={save} style={{ justifySelf: "start" }}><Check size={14} /> Save</button>
            {remapConfirm && (
              <div className="card phd-fade-in" style={{ padding: ".85rem", borderColor: "var(--warn)", borderLeft: "3px solid var(--warn)", display: "grid", gap: ".55rem" }}>
                <div style={{ display: "flex", gap: ".5rem", alignItems: "center", fontWeight: 650 }}><AlertTriangle size={16} color="var(--warn)" /> That folder looks like a different codebase</div>
                <p className="muted" style={{ fontSize: ".82rem", margin: 0 }}>{remapConfirm.warning}</p>
                {remapConfirm.missing.length > 0 && <div className="muted" style={{ fontSize: ".74rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>Not found there: {remapConfirm.missing.join(", ")}</div>}
                <p className="muted" style={{ fontSize: ".76rem", margin: 0 }}>Your tasks, bugs, memory, mind-maps, boards and docs are keyed by the project — none of them are touched. Only the file map would stop lining up.</p>
                <div style={{ display: "flex", gap: ".5rem" }}>
                  <button className="btn btn-accent" onClick={() => applyRemap(remapConfirm.path, true)}><Check size={14} /> Switch anyway</button>
                  <button className="btn btn-ghost" onClick={() => setRemapConfirm(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gap: ".4rem", fontSize: ".88rem" }}>
            {p.rootPath ? <Row icon={FileCode2} label="Root"><code>{p.rootPath}</code></Row> : <span className="muted">No root path set — add one to enable indexing, the bubble, and features.</span>}
            {p.framework && <Row icon={Server} label="Framework"><span className="chip">{p.framework}</span></Row>}
            {p.benchPath && <Row icon={Server} label="Bench"><code>{p.benchPath}</code><span className="muted" style={{ fontSize: ".72rem" }}>where bench commands + sites live</span></Row>}
            {p.rootPath && <Row icon={KeyRound} label="API key">
              <button className="btn btn-ghost" style={{ padding: ".2rem .5rem", fontSize: ".78rem" }} disabled={keyBusy} onClick={writeKeyFile}>
                <KeyRound size={13} /> {keyBusy ? "Writing…" : "Write key file to folder"}
              </button>
              <span className="muted" style={{ fontSize: ".72rem" }}>creates <code>tpe-api-key.json</code> (git-ignored); regenerating revokes the old key</span>
            </Row>}
            {p.repoUrl && <Row icon={GitBranch} label="Repo"><a href={p.repoUrl} target="_blank" rel="noreferrer">{p.repoUrl} <ExternalLink size={11} /></a></Row>}
            {p.githubUrl && <Row icon={GitBranch} label="GitHub"><a href={p.githubUrl} target="_blank" rel="noreferrer">{p.githubUrl} <ExternalLink size={11} /></a></Row>}
            {p.gitlabUrl && <Row icon={GitFork} label="GitLab"><a href={p.gitlabUrl} target="_blank" rel="noreferrer">{p.gitlabUrl} <ExternalLink size={11} /></a></Row>}
            {p.homepage && <Row icon={Globe} label="Home"><a href={p.homepage} target="_blank" rel="noreferrer">{p.homepage}</a></Row>}
            {p.description && <p className="muted">{p.description}</p>}
            <p className="muted" style={{ fontSize: ".76rem", marginTop: ".3rem" }}>Authenticated GitHub/GitLab push · pull · PR · merge arrives in a later pass (Git integration).</p>
          </div>
        )}
      </div>

      {/*
        >>> A FRAPPE project does NOT show the project-level Connections panel: its connections are
        per APP and live on the Frappe tab. Showing both meant two panels answering overlapping
        questions, and the vaguer one (the whole bench connects to X) is the wrong answer for a
        container of independent apps.
      */}
      {p.framework !== "frappe" && (
        <ConnectionsPanel
          project={{ id: p.id, name: p.name, groupId: p.groupId, groupRole: p.groupRole }}
          onUpdate={(patch) => setP({ ...p, ...patch })}
        />
      )}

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
          {p.aiPhilosophy && <div style={{ marginTop: ".6rem" }}><div className="muted" style={{ fontSize: ".74rem" }}>Project / AI</div><div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderRich(p.aiPhilosophy) }} /></div>}
          {p.uiPhilosophy && <div style={{ marginTop: ".6rem" }}><div className="muted" style={{ fontSize: ".74rem" }}>UI</div><div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderRich(p.uiPhilosophy) }} /></div>}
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

type FeatureView = { name: string; tag: string; dirs: string[]; purpose: string | null; useCases: string[]; navigation: string | null; lastUpdated: string | null; openItems: { ref: string; kind: string; title: string }[] };
function Features({ p, reindex, indexing }: { p: Project; reindex: () => void; indexing: boolean }) {
  const router = useRouter();
  const g = p.depGraph;
  const apps = useBenchApps(p.id);
  /*
    >>> Features are per APP, like docs / assets / notes / tasks. Without this the tab answered for
    the project's own app whichever app you had selected — the same bug already reported against
    Docs and against the raise-a-task module picker.
  */
  const [app, setApp] = useState(p.frappeApp ?? "");
  /*
    The loaded set remembers WHICH app it is for, so "still loading" is simply "not this app's data
    yet" — no clearing on the way in, and a slow answer for the app you just left can never be
    painted under the app you just picked.
  */
  const [loaded, setLoaded] = useState<{ app: string; list: FeatureView[] } | null>(null);
  useEffect(() => {
    let alive = true;
    const settle = (list: FeatureView[]) => { if (alive) setLoaded({ app, list }); };
    fetch(`/api/projects/${p.id}/features${app ? `?app=${encodeURIComponent(app)}` : ""}`)
      .then((r) => (r.ok ? r.json() : { features: [] }))
      .then((d) => settle(d.features || [])).catch(() => settle([]));
    return () => { alive = false; };
  }, [p.id, p.indexedAt, app]);
  const views = loaded?.app === app ? loaded.list : null;
  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="features" />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".5rem" }}>
        <p className="muted" style={{ fontSize: ".82rem" }}>
          {app ? <>What <strong>{app}</strong> does</> : "What this app does"} — each feature with its purpose, its folders, when it last changed, and the open work against it.
        </p>
        <div style={{ display: "flex", gap: ".4rem" }}>
          <button className="btn" onClick={reindex} disabled={indexing}><RefreshCw size={14} className={indexing ? "spin" : ""} /> Re-index</button>
          {p.depFlowId && <button className="btn btn-accent" onClick={() => router.push(`/flow/${p.depFlowId}`)}><Waypoints size={14} /> Dependency map</button>}
        </div>
      </div>
      {g && !app && (
        <div className="muted" style={{ fontSize: ".78rem", marginBottom: ".75rem" }}>
          {g.nodes.length} features · {g.edges.length} links · from {g.sourceFiles.toLocaleString()} parsed source files. <span style={{ fontStyle: "italic" }}>Ask Claude to write each feature&apos;s purpose &amp; use-cases (it saves them via the features API).</span>
        </div>
      )}
      {!views ? <p className="muted">Loading features…</p> : views.length === 0 ? (
        <p className="muted">{app ? <>Nothing found under <strong>{app}</strong> — check the bench folder is set.</> : "No features mapped yet — re-index (needs a root path)."}</p>
      ) : (
        <div style={{ display: "grid", gap: ".75rem" }}>
          {views.map((f) => (
            <div key={f.tag} className="card" style={{ padding: ".85rem 1rem", display: "grid", gap: ".4rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
                <strong style={{ fontSize: ".95rem" }}>{f.name}</strong>
                <span className="chip" style={{ fontSize: ".66rem" }}>{f.tag}</span>
                {f.lastUpdated && <span className="muted" style={{ fontSize: ".72rem", marginLeft: "auto" }}>last changed {new Date(f.lastUpdated).toLocaleDateString()}</span>}
              </div>
              {f.purpose
                ? <p style={{ fontSize: ".84rem", margin: 0 }}>{f.purpose}</p>
                : <p className="muted" style={{ fontSize: ".78rem", margin: 0, fontStyle: "italic" }}>No description yet — ask Claude to write this feature&apos;s purpose.</p>}
              {f.useCases.length > 0 && (
                <div>
                  <span className="muted" style={{ fontSize: ".72rem" }}>Use cases</span>
                  <ul style={{ margin: ".2rem 0 0", paddingLeft: "1.1rem" }}>{f.useCases.map((u, i) => <li key={i} style={{ fontSize: ".8rem" }}>{u}</li>)}</ul>
                </div>
              )}
              {f.navigation && <div style={{ fontSize: ".78rem" }}><span className="muted">How to get there: </span>{f.navigation}</div>}
              <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap" }}>
                {f.dirs.map((d) => <span key={d} className="chip muted" style={{ fontSize: ".66rem", fontFamily: "ui-monospace, monospace" }}><FolderTree size={10} /> {d}</span>)}
              </div>
              {f.openItems.length > 0 && (
                <div style={{ display: "flex", gap: ".35rem", flexWrap: "wrap", alignItems: "center" }}>
                  <span className="muted" style={{ fontSize: ".72rem" }}>Open work:</span>
                  {f.openItems.map((it) => {
                    const meta = ITEM_META[it.kind] ?? ITEM_META.task;
                    return <span key={it.ref} className="chip" title={it.title} style={{ fontSize: ".66rem", color: meta.color }}><meta.Icon size={10} /> #{it.ref}</span>;
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// task / bug / improvement all live in ONE section now (they share the same Raise modal).
const ITEM_META: Record<string, { label: string; color: string; Icon: typeof ListTodo }> = {
  task: { label: "task", color: "var(--accent)", Icon: ListTodo },
  issue: { label: "bug", color: "var(--danger)", Icon: Bug },
  improvement: { label: "improvement", color: "var(--ok)", Icon: Lightbulb },
};
const closedFor = (kind: string) => (kind === "issue" ? "resolved" : "closed");

function Items({ projectId, items, setItems, defaultApp }: { projectId: string; items: Item[]; setItems: (u: (p: Item[]) => Item[]) => void; defaultApp?: string | null }) {
  const [open, setOpen] = useState(false);
  // Frappe bench: show one app's work at a time (see AppScope).
  const apps = useBenchApps(projectId);
  // >>> The app set as "the project" in the Frappe tab is the default scope here (user directive).
  const [app, setApp] = useState(defaultApp ?? "");
  const [scoped, setScoped] = useState<Item[] | null>(null);
  useEffect(() => {
    if (!app) { setScoped(null); return; }
    fetch(`/api/projects/${projectId}/items?app=${encodeURIComponent(app)}`)
      .then((r) => (r.ok ? r.json() : [])).then(setScoped).catch(() => setScoped([]));
  }, [projectId, app]);
  const shown = app ? (scoped ?? []) : items;
  async function setStatus(id: string, status: string) {
    const res = await fetch(`/api/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
    if (res.ok) { const it: Item = await res.json(); setItems((p) => p.map((x) => x.id === id ? it : x)); }
  }
  async function remove(id: string) { await fetch(`/api/items/${id}`, { method: "DELETE" }); setItems((p) => p.filter((x) => x.id !== id)); }
  /*
    Re-file an item under another app of the bench. It LEAVES the scope you are looking at, so it
    drops out of this list — which is the honest thing to show: the item now lives in that app's
    tasks & issues. (An item's app used to be fixed at creation; a wrong one needed SQL.)
  */
  async function setItemApp(id: string, nextApp: string) {
    const res = await fetch(`/api/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: nextApp }) });
    if (!res.ok) { toast((await res.json().catch(() => ({}))).error || "Couldn't set the app.", "error"); return; }
    const moved: Item = await res.json();
    const stillInScope = (moved.appRef ?? "") === app;
    if (app) setScoped((p) => (p ?? []).filter((x) => x.id !== id).concat(stillInScope ? [moved] : []));
    else setItems((p) => p.map((x) => (x.id === id ? moved : x)).filter((x) => stillInScope || x.id !== id));
    toast(nextApp ? `#${moved.ref} filed under ${nextApp}.` : `#${moved.ref} moved to the bench itself.`, "success");
  }

  const openCount = shown.filter((i) => i.status === "open").length;
  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="tasks & issues" />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".75rem" }}>
        <div className="muted" style={{ fontSize: ".82rem" }}>
          {openCount} open · {shown.length - openCount} done
        </div>
        <button className="btn btn-accent" onClick={() => setOpen(!open)}><Plus size={14} /> Raise</button>
      </div>
      {open && (
        <div className="card" style={{ padding: ".85rem", marginBottom: ".75rem" }}>
          <RaiseItem presetProjectId={projectId} presetApp={app || undefined} onCreated={(it) => { if (app) setScoped((p) => [it as Item, ...(p ?? [])]); else setItems((p) => [it as Item, ...p]); setOpen(false); }} />
        </div>
      )}
      <div style={{ display: "grid", gap: ".5rem" }}>
        {shown.length === 0 ? <p className="muted">Nothing yet — raise a task, bug or improvement above.</p> : shown.map((it) => {
          const km = ITEM_META[it.kind] ?? ITEM_META.task;
          const closedStatus = closedFor(it.kind);
          return (
            <div key={it.id} className="card" style={{ padding: ".65rem .75rem", opacity: it.status === "open" ? 1 : 0.6 }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: ".5rem" }}>
                <span className="chip" style={{ background: `color-mix(in srgb, ${km.color} 16%, transparent)`, color: km.color, display: "inline-flex", alignItems: "center", gap: ".2rem" }}><km.Icon size={11} /> {km.label}</span>
                <span className="chip" style={{ background: it.status === "open" ? "color-mix(in srgb, var(--warn) 16%, transparent)" : "color-mix(in srgb, var(--ok) 16%, transparent)", color: it.status === "open" ? "var(--warn)" : "var(--ok)" }}>{it.status}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 550, fontSize: ".9rem" }}>
                    <span className="muted" style={{ fontFamily: "ui-monospace, monospace", fontSize: ".76rem", marginRight: ".4rem" }}>#{it.ref}</span>{it.title}
                  </div>
                  {it.dirRef && <span className="chip" style={{ marginTop: ".3rem" }}><FolderTree size={11} /> {it.dirRef}</span>}
                  {/* Frappe bench: which app this work is in — changeable here, because an item is
                      raised under whichever scope the tab was showing and a wrong one is easy to make. */}
                  {apps.length > 0 && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", marginTop: ".3rem", marginLeft: it.dirRef ? ".35rem" : 0 }}>
                      <Package size={11} className="muted" />
                      <Dropdown value={it.appRef || ""} onChange={(v) => setItemApp(it.id, v)} size="sm" width={148}
                        options={[
                          { value: "", label: "the bench itself" },
                          ...apps.map((a) => ({ value: a, label: a })),
                          ...(it.appRef && !apps.includes(it.appRef) ? [{ value: it.appRef, label: `${it.appRef} (not in this bench)` }] : []),
                        ]} />
                    </div>
                  )}
                  {it.body && <div className="phd-rich muted" style={{ fontSize: ".82rem", marginTop: ".3rem" }} dangerouslySetInnerHTML={{ __html: it.body }} />}
                </div>
                {it.status === "open"
                  ? <button className="btn btn-ghost" title={`Mark ${closedStatus}`} onClick={() => setStatus(it.id, closedStatus)}><Check size={15} color="var(--ok)" /></button>
                  : <button className="btn btn-ghost" title="Reopen" onClick={() => setStatus(it.id, "open")}><RefreshCw size={14} /></button>}
                <button className="btn btn-ghost" onClick={() => remove(it.id)}><Trash2 size={14} color="var(--danger)" /></button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MemoryTab({ projectId, memory, setMemory, defaultApp }: { projectId: string; memory: Memory[]; setMemory: (u: (p: Memory[]) => Memory[]) => void; defaultApp?: string | null }) {
  const [content, setContent] = useState("");
  const apps = useBenchApps(projectId);
  // >>> The app set as "the project" in the Frappe tab is the default scope here (user directive).
  const [app, setApp] = useState(defaultApp ?? "");
  const [scoped, setScoped] = useState<Memory[] | null>(null);
  useEffect(() => {
    if (!app) { setScoped(null); return; }
    fetch(`/api/projects/${projectId}/memory?app=${encodeURIComponent(app)}`)
      .then((r) => (r.ok ? r.json() : [])).then(setScoped).catch(() => setScoped([]));
  }, [projectId, app]);
  const shownMemory = app ? (scoped ?? []) : memory;
  // Removed notes are kept (soft delete) so they can be revived — load them lazily.
  const [removed, setRemoved] = useState<Memory[]>([]);
  const [showRemoved, setShowRemoved] = useState(false);
  useEffect(() => {
    fetch(`/api/projects/${projectId}/memory?trash=1`).then((r) => r.ok ? r.json() : []).then(setRemoved).catch(() => {});
  }, [projectId]);

  async function add() {
    if (!content.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/memory`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: content.trim(), app: app || undefined }) });
    if (res.ok) { const m: Memory = await res.json(); if (app) setScoped((p) => [m, ...(p ?? [])]); else setMemory((p) => [m, ...p]); setContent(""); }
  }
  // Delete is SOFT: the note moves to "Recently removed", where it can be revived.
  async function remove(m: Memory) {
    const res = await fetch(`/api/memory/${m.id}`, { method: "DELETE" });
    if (res.ok) { setMemory((p) => p.filter((x) => x.id !== m.id)); setRemoved((r) => [m, ...r]); toast("Removed — you can revive it below.", "success"); }
  }
  async function revive(m: Memory) {
    const res = await fetch(`/api/memory/${m.id}/revive`, { method: "POST" });
    if (res.ok) { setRemoved((r) => r.filter((x) => x.id !== m.id)); setMemory((p) => [m, ...p]); toast("Revived.", "success"); }
  }

  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="memory" />
      <p className="muted" style={{ fontSize: ".82rem", marginBottom: ".6rem" }}>Durable project memory — non-obvious facts you or Claude should not forget. <strong>Markdown &amp; rich text are supported</strong> and rendered. Removing a note is reversible — it can be <strong>revived</strong>.</p>
      <div className="card" style={{ padding: ".75rem", marginBottom: ".75rem", display: "grid", gap: ".5rem" }}>
        <MarkdownEditor value={content} onChange={setContent} minHeight={200} placeholder="Remember that…  press / for blocks (markdown supported)" />
        <button className="btn btn-accent" onClick={add} style={{ justifySelf: "start" }}><Plus size={14} /> Remember</button>
      </div>
      <div style={{ display: "grid", gap: ".5rem" }}>
        {shownMemory.length === 0 ? <p className="muted">No memory yet.</p> : shownMemory.map((m) => (
          <div key={m.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", gap: ".55rem", alignItems: "flex-start" }}>
            <Brain size={15} color="var(--accent)" style={{ marginTop: 2, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="phd-rich" style={{ fontSize: ".86rem" }} dangerouslySetInnerHTML={{ __html: renderRich(m.content) }} />
              <div className="muted" style={{ fontSize: ".7rem", marginTop: ".4rem" }}>{m.author} · {fmtTs(m.createdAt)}</div>
            </div>
            <button className="btn btn-ghost" onClick={() => remove(m)} title="Remove (revivable)"><Trash2 size={14} color="var(--danger)" /></button>
          </div>
        ))}
      </div>

      {removed.length > 0 && (
        <div style={{ marginTop: "1.1rem" }}>
          <button className="btn btn-ghost" onClick={() => setShowRemoved((s) => !s)} style={{ fontSize: ".76rem", color: "var(--muted)" }}>
            <RotateCcw size={13} /> Recently removed ({removed.length})
          </button>
          {showRemoved && (
            <div className="phd-fade-in" style={{ display: "grid", gap: ".5rem", marginTop: ".5rem" }}>
              {removed.map((m) => (
                <div key={m.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", gap: ".55rem", alignItems: "flex-start", opacity: .8, background: "var(--surface)" }}>
                  <Brain size={15} className="muted" style={{ marginTop: 2, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="phd-rich" style={{ fontSize: ".86rem" }} dangerouslySetInnerHTML={{ __html: renderRich(m.content) }} />
                    <div className="muted" style={{ fontSize: ".7rem", marginTop: ".4rem" }}>removed{m.deletedAt ? ` · ${fmtTs(m.deletedAt)}` : ""}</div>
                  </div>
                  <button className="btn" onClick={() => revive(m)} title="Bring this memory back"><RotateCcw size={13} /> Revive</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RoadmapTab({ projectId, roadmap, setRoadmap, defaultApp }: { projectId: string; roadmap: Roadmap[]; setRoadmap: (u: (p: Roadmap[]) => Roadmap[]) => void; defaultApp?: string | null }) {
  const [title, setTitle] = useState("");
  const apps = useBenchApps(projectId);
  // >>> The app set as "the project" in the Frappe tab is the default scope here (user directive).
  const [app, setApp] = useState(defaultApp ?? "");
  const [scoped, setScoped] = useState<Roadmap[] | null>(null);
  useEffect(() => {
    if (!app) { setScoped(null); return; }
    fetch(`/api/projects/${projectId}/roadmap?app=${encodeURIComponent(app)}`)
      .then((r) => (r.ok ? r.json() : [])).then(setScoped).catch(() => setScoped([]));
  }, [projectId, app]);
  const shownRoadmap = app ? (scoped ?? []) : roadmap;
  const cols: { id: string; label: string }[] = [{ id: "planned", label: "Planned" }, { id: "in_progress", label: "In progress" }, { id: "done", label: "Done" }];
  async function add() {
    if (!title.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/roadmap`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: title.trim(), app: app || undefined }) });
    if (res.ok) { const r: Roadmap = await res.json(); if (app) setScoped((p) => [...(p ?? []), r]); else setRoadmap((p) => [...p, r]); setTitle(""); }
  }
  async function move(id: string, status: string) {
    await fetch(`/api/roadmap/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
    setRoadmap((p) => p.map((x) => x.id === id ? { ...x, status } : x));
    setScoped((p) => p ? p.map((x) => x.id === id ? { ...x, status } : x) : p);
  }
  async function remove(id: string) { await fetch(`/api/roadmap/${id}`, { method: "DELETE" }); setRoadmap((p) => p.filter((x) => x.id !== id)); setScoped((p) => p ? p.filter((x) => x.id !== id) : p); }
  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="roadmap" />
      <div className="card" style={{ padding: ".6rem .75rem", marginBottom: ".9rem", display: "flex", gap: ".5rem" }}>
        <input className="input" placeholder="Add a roadmap item / upcoming feature…" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="btn btn-accent" onClick={add}><Plus size={14} /> Add</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: ".75rem" }}>
        {cols.map((c) => (
          <div key={c.id} className="card" style={{ padding: ".6rem" }}>
            <div style={{ fontWeight: 650, marginBottom: ".5rem" }}>{c.label} <span className="muted">{shownRoadmap.filter((r) => r.status === c.id).length}</span></div>
            <div style={{ display: "grid", gap: ".4rem" }}>
              {shownRoadmap.filter((r) => r.status === c.id).map((r) => (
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

/*
  One SOP step's body — scrollable when it's long, so a single big step (a pasted standing
  prompt, say) can't push every other step off the page.

  >>> WHY the hint and the visible scrollbar: macOS hides scrollbars until you scroll, so a
  plain capped box reads as "the content got cut" — that exact confusion was reported before.
  The cap is therefore only applied when the content ACTUALLY overflows, and when it does we
  say so and keep the scrollbar visible. `overscrollBehavior: contain` stops the page from
  scrolling on once you reach the end.
*/
const SOP_MAX = 320;
function SopBody({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const check = () => setOverflows(el.scrollHeight > SOP_MAX + 8);
    check();
    const ro = new ResizeObserver(check); ro.observe(el);
    return () => ro.disconnect();
  }, [html]);
  return (
    <>
      <div
        ref={ref}
        className="phd-rich"
        style={{
          fontSize: ".9rem",
          maxHeight: overflows ? SOP_MAX : undefined,
          overflowY: overflows ? "auto" : undefined,
          overscrollBehavior: "contain",
          scrollbarWidth: "thin",
          paddingRight: overflows ? ".5rem" : undefined,
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {overflows && <div className="muted" style={{ fontSize: ".7rem", marginTop: ".3rem" }}>Long step — scroll inside to read it all.</div>}
    </>
  );
}

function SopTab({ projectId, sop, setSop, defaultApp }: { projectId: string; sop: Sop[]; setSop: (u: (p: Sop[]) => Sop[]) => void; defaultApp?: string | null }) {
  const [text, setText] = useState(""); const [dirRef, setDirRef] = useState(""); const [skillRef, setSkillRef] = useState("");
  /* A Frappe bench holds many apps, each with its OWN SOP. "" = the project/bench itself. */
  // >>> The app set as "the project" in the Frappe tab is the default scope here (user directive).
  const [app, setApp] = useState(defaultApp ?? "");
  const [apps, setApps] = useState<string[]>([]);
  const [list, setList] = useState<Sop[]>(sop);
  // In-place editing of an existing step (id being edited + its draft fields).
  const [editId, setEditId] = useState<string | null>(null);
  const [editText, setEditText] = useState(""); const [editDir, setEditDir] = useState(""); const [editSkill, setEditSkill] = useState("");
  useEffect(() => {
    fetch(`/api/projects/${projectId}/frappe`).then((r) => (r.ok ? r.json() : null))
      .then((d) => setApps(d?.isBench && Array.isArray(d.apps) ? d.apps.map((a: { name: string }) => a.name) : []))
      .catch(() => setApps([]));
  }, [projectId]);
  useEffect(() => {
    fetch(`/api/projects/${projectId}/sop${app ? `?app=${encodeURIComponent(app)}` : ""}`)
      .then((r) => (r.ok ? r.json() : [])).then(setList).catch(() => setList([]));
  }, [projectId, app]);
  async function add() {
    if (!text.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/sop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.trim(), dirRef: dirRef.trim() || undefined, skillRef: skillRef.trim() || undefined, app: app || undefined }) });
    if (res.ok) { const s: Sop = await res.json(); setList((p) => [...p, s]); if (!app) setSop((p) => [...p, s]); setText(""); setDirRef(""); setSkillRef(""); }
  }
  async function remove(id: string) { await fetch(`/api/sop/${id}`, { method: "DELETE" }); setList((p) => p.filter((x) => x.id !== id)); setSop((p) => p.filter((x) => x.id !== id)); }
  /* Save an edited step — the text is markdown of any length (no silent truncation). */
  async function saveEdit() {
    if (!editId || !editText.trim()) return;
    const res = await fetch(`/api/sop/${editId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: editText, dirRef: editDir.trim() || null, skillRef: editSkill.trim() || null }),
    });
    if (!res.ok) { toast("Could not save the step.", "error"); return; }
    const updated: Sop = await res.json();
    const swap = (p: Sop[]) => p.map((x) => (x.id === updated.id ? updated : x));
    setList(swap); setSop(swap);
    setEditId(null); toast("Step saved.", "success");
  }
  return (
    <div>
      <div className="card" style={{ padding: ".85rem", marginBottom: "1rem", borderColor: "var(--accent)" }}>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center", fontWeight: 650 }}><ClipboardList size={16} color="var(--accent)" /> Read this before touching the code</div>
        <p className="muted" style={{ fontSize: ".8rem", marginTop: ".3rem" }}>The PhD-engineer Phase-1 discipline for THIS project — numbered steps, the directories they touch, and the skills needed.</p>
      </div>
      {/*
        >>> COPYING THE SOP hands over the whole MISSION, not just the steps: the SOP, the connected
        projects' real folder paths, and §1/§3. A person pasting this into Claude should not have to
        remember to also fetch the connections — that is exactly the thing that gets forgotten, and
        the forgotten session is the one that breaks a connected app.
      */}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: ".6rem" }}>
        <button className="btn" style={{ padding: ".3rem .65rem", fontSize: ".8rem" }}
          title="SOP + connected project paths + the before/after prompt — everything Claude needs to start"
          onClick={async () => {
            const r = await fetch(`/api/projects/${projectId}/briefing?format=md${app ? `&app=${encodeURIComponent(app)}` : ""}`);
            if (!r.ok) { toast("Could not build the briefing.", "error"); return; }
            try { await navigator.clipboard.writeText(await r.text()); toast("Copied — SOP, connected paths and the before/after prompt.", "success"); }
            catch { toast("Could not reach the clipboard — select and copy manually", "error"); }
          }}>
          <ClipboardList size={14} /> Copy SOP for Claude
        </button>
      </div>
      {apps.length > 0 && (
        <div className="card" style={{ padding: ".6rem .8rem", marginBottom: "1rem", display: "flex", alignItems: "center", gap: ".6rem", flexWrap: "wrap" }}>
          <span style={{ fontSize: ".82rem", fontWeight: 550 }}>SOP for</span>
          <Dropdown value={app} onChange={setApp}
            options={[{ value: "", label: "the bench itself" }, ...apps.map((a) => ({ value: a, label: a }))]} />
          <span className="muted" style={{ fontSize: ".73rem" }}>
            {app ? <>Steps here belong to <strong>{app}</strong> only.</> : <>Each app in this bench keeps its own SOP — pick one to write it.</>}
          </span>
        </div>
      )}
      <div style={{ display: "grid", gap: ".5rem" }}>
        {list.length === 0 ? <p className="muted">No SOP yet — add the first step below.</p> : list.map((s, i) => (
          <div key={s.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", gap: ".7rem", alignItems: "flex-start" }}>
            <span style={{ fontWeight: 700, color: "var(--accent)", minWidth: 30 }}>#{i + 1}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              {editId === s.id ? (
                /* Edit in place — a SOP is refined as the project's standard changes. */
                <div style={{ display: "grid", gap: ".5rem" }}>
                  <MarkdownEditor value={editText} onChange={setEditText} minHeight={180} placeholder="Step — markdown, any length" />
                  <div style={{ display: "flex", gap: ".5rem" }}>
                    <input className="input" placeholder="dir ref (optional)" value={editDir} onChange={(e) => setEditDir(e.target.value)} />
                    <input className="input" placeholder="skill (optional)" value={editSkill} onChange={(e) => setEditSkill(e.target.value)} />
                  </div>
                  <div style={{ display: "flex", gap: ".4rem" }}>
                    <button className="btn btn-accent" style={{ padding: ".25rem .6rem", fontSize: ".78rem" }} onClick={saveEdit}><Check size={13} /> Save</button>
                    <button className="btn btn-ghost" style={{ padding: ".25rem .55rem", fontSize: ".78rem" }} onClick={() => setEditId(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <SopBody html={renderRich(s.text)} />
                  <div style={{ display: "flex", gap: ".4rem", marginTop: ".4rem", flexWrap: "wrap" }}>
                    {s.dirRef && <span className="chip"><FolderTree size={11} /> {s.dirRef}</span>}
                    {s.skillRef && <span className="chip">skill: {s.skillRef}</span>}
                  </div>
                </>
              )}
            </div>
            {editId !== s.id && (
              <span style={{ display: "flex", gap: ".2rem", flexShrink: 0 }}>
                <button className="btn btn-ghost" title="Edit this step" onClick={() => { setEditId(s.id); setEditText(s.text); setEditDir(s.dirRef ?? ""); setEditSkill(s.skillRef ?? ""); }}><Pencil size={14} /></button>
                <button className="btn btn-ghost" onClick={() => remove(s.id)}><Trash2 size={14} color="var(--danger)" /></button>
              </span>
            )}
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

/*
  The AI log as a CONVERSATION, not a list of AI actions.

  >>> WHY: it used to record only what Claude did, so the trail was one-sided — you
  could see the work but never the request that caused it, which is exactly the context
  a later session needs to judge whether the work was right. The log already carries an
  `actor`, so a request logged as "you" renders as your turn and the work as Claude's,
  reading top-to-bottom as the exchange that actually happened.
*/
/*
  >>> WHY this polls (user rework, UAT "not works, and not live instant it should be
  non-negotiable"): the log is the one surface written from OUTSIDE the browser — a CLI
  session calls `phd_log` while the person watches this tab. The old version seeded the
  list once from the server render and froze it, so a prompt logged over the CLI never
  appeared without a full page reload. From the user's seat that reads as "the logging
  doesn't work". It now refetches on a short interval so entries land on their own.

  RULE: poll only while THIS tab is mounted (it unmounts on tab-switch) and the page is
  visible — the same lightweight polling the indexer above uses, not a second mechanism
  (SSE). New bubbles carry `phd-fade-in`, so React animates only the genuinely new rows
  (existing DOM is reused by key) — that motion IS the "it's live" signal.
*/
const LOG_ACTOR_IS_CLAUDE = (a: string) => /^(ai|claude|assistant|bot)$/i.test(a.trim());

function LogTab({ projectId, log: initial }: { projectId: string; log: Log[] }) {
  const [log, setLog] = useState(initial);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!stopped && document.visibilityState === "visible") {
        try {
          const r = await fetch(`/api/projects/${projectId}/log`);
          if (r.ok && !stopped) setLog(await r.json());
        } catch { /* transient — next tick retries */ }
      }
      if (!stopped) timer = setTimeout(tick, 3000);
    };
    tick();                                   // fetch at once so returning to the tab is fresh
    return () => { stopped = true; clearTimeout(timer); };
  }, [projectId]);

  // newest → oldest (user directive): the latest turn sits at the top, no scrolling to
  // catch up. The API already returns newest-first, so render it as-is.
  const thread = log;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".9rem", flexWrap: "wrap" }}>
        <p className="muted" style={{ fontSize: ".82rem", margin: 0, flex: 1, minWidth: 240 }}>
          The conversation on this project — <strong>what you asked</strong> and <strong>what Claude did</strong>, newest first.
          Entries render as markdown, in any language.
        </p>
        <span title="Updates on its own — including prompts logged from the CLI" style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", fontSize: ".7rem", fontWeight: 650, color: "var(--muted)" }}>
          <span className="phd-live-dot" style={{ width: 7, height: 7, borderRadius: 999, background: "#22c55e" }} /> Live
        </span>
      </div>
      {thread.length === 0 ? <p className="muted">Nothing logged yet.</p> : (
        <div style={{ display: "grid", gap: ".6rem" }}>
          {thread.map((e) => {
            const claude = LOG_ACTOR_IS_CLAUDE(e.actor);   // robust to a stray "claude"/"assistant"
            const mine = !claude;                          // "you" / a person's name sits on the right
            return (
              <div key={e.id} className="phd-fade-in" style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start" }}>
                <div style={{ maxWidth: "min(760px, 88%)", minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: ".45rem", marginBottom: ".2rem", flexDirection: mine ? "row-reverse" : "row" }}>
                    <span style={{ fontSize: ".74rem", fontWeight: 650, color: mine ? "var(--accent)" : "var(--ink)" }}>
                      {claude ? "Claude" : e.actor === "you" ? "You" : e.actor}
                    </span>
                    <span className="muted" style={{ fontSize: ".7rem" }}>{fmtTs(e.createdAt)}</span>
                  </div>
                  <div className="phd-rich" style={{
                    fontSize: ".85rem", padding: ".65rem .85rem", borderRadius: 12,
                    // your turn is tinted and corner-notched toward you; Claude's is plain surface
                    background: mine ? "color-mix(in srgb, var(--accent) 10%, transparent)" : "var(--surface)",
                    border: `1px solid ${mine ? "color-mix(in srgb, var(--accent) 28%, transparent)" : "var(--line)"}`,
                    borderTopRightRadius: mine ? 4 : 12, borderTopLeftRadius: mine ? 12 : 4,
                  }} dangerouslySetInnerHTML={{ __html: renderRich(e.action) }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
