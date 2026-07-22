"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  GitBranch, GitFork, Globe, RefreshCw, HardDrive, FileCode2, Waypoints, Boxes,
  ListTodo, Bug, Brain, Map, Plus, Trash2, Check, ExternalLink,
} from "lucide-react";
import { DirBubble, humanBytes } from "./DirBubble";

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
interface Project {
  id: string; name: string; slug: string; rootPath: string | null; description: string | null;
  githubUrl: string | null; gitlabUrl: string | null; homepage: string | null; setupGuide: string | null;
  sizeBytes: number | null; fileCount: number | null; indexedAt: string | null;
  techStack: Tech[]; dirTree: DirNode | null; features: Feature[];
}
interface Item { id: string; kind: "task" | "issue"; status: string; title: string; body: string | null; createdAt: string }
interface Memory { id: string; content: string; author: string; createdAt: string }
interface Roadmap { id: string; title: string; detail: string | null; status: string; createdAt: string }

const TABS = [
  { id: "overview", label: "Overview", icon: Boxes },
  { id: "bubble", label: "Dir bubble", icon: HardDrive },
  { id: "features", label: "Features", icon: Waypoints },
  { id: "tasks", label: "Tasks", icon: ListTodo },
  { id: "issues", label: "Issues", icon: Bug },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "roadmap", label: "Roadmap", icon: Map },
] as const;

export function ProjectView({ project: p0, items: i0, memory: m0, roadmap: r0 }: { project: Project; items: Item[]; memory: Memory[]; roadmap: Roadmap[] }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("overview");
  const [p, setP] = useState(p0);
  const [items, setItems] = useState(i0);
  const [memory, setMemory] = useState(m0);
  const [roadmap, setRoadmap] = useState(r0);
  const [indexing, setIndexing] = useState(false);
  const router = useRouter();

  async function reindex() {
    if (!p.rootPath) { alert("Set a root path in Overview first."); return; }
    setIndexing(true);
    const res = await fetch(`/api/projects/${p.id}/index`, { method: "POST" });
    setIndexing(false);
    if (res.ok) { const d = await res.json(); setP(d.project); }
    else alert((await res.json()).error || "indexing failed");
  }

  return (
    <div>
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
      {tab === "bubble" && (p.dirTree ? <DirBubble tree={p.dirTree} /> : <EmptyIndex reindex={reindex} indexing={indexing} rootPath={p.rootPath} />)}
      {tab === "features" && <Features p={p} reindex={reindex} indexing={indexing} onMap={() => router.refresh()} />}
      {tab === "tasks" && <Items kind="task" projectId={p.id} items={items} setItems={setItems} />}
      {tab === "issues" && <Items kind="issue" projectId={p.id} items={items} setItems={setItems} />}
      {tab === "memory" && <MemoryTab projectId={p.id} memory={memory} setMemory={setMemory} />}
      {tab === "roadmap" && <RoadmapTab projectId={p.id} roadmap={roadmap} setRoadmap={setRoadmap} />}
    </div>
  );
}

function Overview({ p, setP, reindex, indexing }: { p: Project; setP: (p: Project) => void; reindex: () => void; indexing: boolean }) {
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ rootPath: p.rootPath || "", githubUrl: p.githubUrl || "", gitlabUrl: p.gitlabUrl || "", homepage: p.homepage || "", description: p.description || "", setupGuide: p.setupGuide || "" });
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
            <textarea className="input" placeholder="How to set up (markdown)…" rows={4} value={form.setupGuide} onChange={(e) => setForm({ ...form, setupGuide: e.target.value })} />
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

function Features({ p, reindex, indexing, onMap }: { p: Project; reindex: () => void; indexing: boolean; onMap: () => void }) {
  const router = useRouter();
  async function makeMap() {
    // Build a structure mind-map from the auto feature↔dir map (dependency overview).
    const els: Record<string, unknown>[] = [{ id: "root", kind: "rect", x: 0, y: 0, w: 220, h: 90, text: p.name, tag: "project" }];
    p.features.forEach((f, i) => {
      const col = i % 4, row = Math.floor(i / 4);
      els.push({ id: `f${i}`, kind: "rect", x: col * 300 - 300, y: 220 + row * 200, w: 220, h: 90, text: f.name, path: f.dirs[0], tag: f.tag });
      els.push({ id: `e${i}`, kind: "arrow", from: "root", to: `f${i}`, anim: true });
    });
    const res = await fetch("/api/flows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `${p.name} — structure`, kind: "architecture", scene: { els }, projectId: p.id }) });
    if (res.ok) { const f = await res.json(); router.push(`/flow/${f.id}`); } else onMap();
  }
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".75rem" }}>
        <p className="muted" style={{ fontSize: ".82rem" }}>Auto-mapped by the indexer — each feature links to its directories.</p>
        <div style={{ display: "flex", gap: ".4rem" }}>
          <button className="btn" onClick={reindex} disabled={indexing}><RefreshCw size={14} /> Re-index</button>
          {p.features.length > 0 && <button className="btn btn-accent" onClick={makeMap}><Waypoints size={14} /> Dependency mind-map</button>}
        </div>
      </div>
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
  const [title, setTitle] = useState(""); const [body, setBody] = useState(""); const [open, setOpen] = useState(false);
  const mine = items.filter((i) => i.kind === kind);
  const closedStatus = kind === "issue" ? "resolved" : "closed";
  async function raise() {
    if (!title.trim()) return;
    const res = await fetch(`/api/projects/${projectId}/items`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, title: title.trim(), body: body.trim() || undefined }) });
    if (res.ok) { const it: Item = await res.json(); setItems((p) => [it, ...p]); setTitle(""); setBody(""); setOpen(false); }
  }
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
        <div className="card" style={{ padding: ".75rem", marginBottom: ".75rem", display: "grid", gap: ".5rem" }}>
          <input className="input" placeholder={`${kind === "task" ? "Task" : "Issue"} title`} value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea className="input" placeholder="Details… (rich text with abbreviations arrives in a later pass)" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          <button className="btn btn-accent" onClick={raise} style={{ justifySelf: "start" }}>Raise</button>
        </div>
      )}
      <div style={{ display: "grid", gap: ".5rem" }}>
        {mine.length === 0 ? <p className="muted">Nothing yet.</p> : mine.map((it) => (
          <div key={it.id} className="card" style={{ padding: ".65rem .75rem", opacity: it.status === "open" ? 1 : 0.6 }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: ".5rem" }}>
              <span className="chip" style={{ background: it.status === "open" ? "color-mix(in srgb, var(--warn) 16%, transparent)" : "color-mix(in srgb, var(--ok) 16%, transparent)", color: it.status === "open" ? "var(--warn)" : "var(--ok)" }}>{it.status}</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 550, fontSize: ".9rem" }}>{it.title}</div>
                {it.body && <div className="muted" style={{ fontSize: ".8rem", whiteSpace: "pre-wrap", marginTop: ".2rem" }}>{it.body}</div>}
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
      <p className="muted" style={{ fontSize: ".82rem", marginBottom: ".6rem" }}>Durable project memory — non-obvious facts you or Claude should not forget.</p>
      <div className="card" style={{ padding: ".75rem", marginBottom: ".75rem", display: "grid", gap: ".5rem" }}>
        <textarea className="input" placeholder="Remember that…" rows={3} value={content} onChange={(e) => setContent(e.target.value)} />
        <button className="btn btn-accent" onClick={add} style={{ justifySelf: "start" }}><Plus size={14} /> Remember</button>
      </div>
      <div style={{ display: "grid", gap: ".5rem" }}>
        {memory.length === 0 ? <p className="muted">No memory yet.</p> : memory.map((m) => (
          <div key={m.id} className="card" style={{ padding: ".65rem .75rem", display: "flex", gap: ".5rem", alignItems: "flex-start" }}>
            <Brain size={15} color="var(--accent)" style={{ marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: ".88rem", whiteSpace: "pre-wrap" }}>{m.content}</div>
              <div className="muted" style={{ fontSize: ".7rem", marginTop: ".25rem" }}>{m.author} · {new Date(m.createdAt).toLocaleString()}</div>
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
