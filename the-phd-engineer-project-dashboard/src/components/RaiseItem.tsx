"use client";
import { useState, useEffect } from "react";
import { ListTodo, Bug, Send, FolderTree, Lightbulb } from "lucide-react";
import { ProjectPicker } from "./ProjectPicker";
import { RichEditor } from "./RichEditor";
import { toast } from "./Toaster";

/*
  Raise a task or issue in RICH TEXT against any project, tagged with the MODULE /
  DIR / SECTION it concerns (user directive). The module options come from the
  selected project's feature↔dir map (the indexer's output); free text is allowed
  too. The board stays AI-managed; a raised item is what a human hands the AI.
*/

/** `presetApp` scopes a raised item to one app of a Frappe bench (see AppScope). */
export function RaiseItem({ presetProjectId, presetApp, onCreated }: { presetProjectId?: string; presetApp?: string; onCreated?: (item: unknown) => void }) {
  const [kind, setKind] = useState<"task" | "issue" | "improvement">("task");
  const [projectId, setProjectId] = useState<string | null>(presetProjectId ?? null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [dirRef, setDirRef] = useState("");
  const [modules, setModules] = useState<{ name: string; dir: string }[]>([]);
  const [busy, setBusy] = useState(false);

  // Auto-suggest module/dir/section from the STRUCTURED codebase (the indexer's
  // output): features first, then every indexed directory in the dir tree, so the
  // user can target any level. Falls back gracefully when a project isn't indexed.
  useEffect(() => {
    if (!projectId) { setModules([]); return; }
    /*
      >>> When an APP is in scope (a Frappe bench), the module/dir options must come from THAT app —
      the project index only covers the project's own app, so without this a task raised against
      `yoddha` offered `chaizup_toc`'s folders (the reported bug).
    */
    if (presetApp) {
      fetch(`/api/projects/${projectId}/app-tree?app=${encodeURIComponent(presetApp)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { dirs?: string[] } | null) => setModules((d?.dirs ?? []).map((dir) => ({ name: dir, dir }))))
        .catch(() => setModules([]));
      return;
    }
    fetch(`/api/projects/${projectId}`).then((r) => r.json())
      .then((p) => {
        const mods: { name: string; dir: string }[] = (p.features || []).map((f: { name: string; dirs: string[] }) => ({ name: `${f.name} (feature)`, dir: f.dirs?.[0] || f.name }));
        const seen = new Set(mods.map((m) => m.dir));
        const walk = (node: { name: string; path: string; children?: unknown[] } | null, depth: number) => {
          if (!node || depth > 5) return;
          for (const raw of node.children || []) {
            const c = raw as { name: string; path: string; children?: unknown[] };
            if (c.path && !seen.has(c.path)) { seen.add(c.path); mods.push({ name: c.name, dir: c.path }); }
            walk(c, depth + 1);
          }
        };
        walk(p.dirTree, 0);
        setModules(mods.slice(0, 300));
      })
      .catch(() => setModules([]));
  }, [projectId, presetApp]);

  async function submit() {
    if (!projectId) { toast("Pick a project first.", "warning"); return; }
    if (!title.trim()) { toast("Give it a title.", "warning"); return; }
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/items`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, title: title.trim(), body: body || undefined, dirRef: dirRef.trim() || undefined, app: presetApp || undefined }),
    });
    setBusy(false);
    if (res.ok) { const item = await res.json(); setTitle(""); setBody(""); setDirRef(""); toast(`Raised #${(item as { ref: string }).ref}`, "success"); onCreated?.(item); }
    else toast((await res.json().catch(() => ({}))).error || "could not raise it", "error");
  }

  return (
    <div style={{ display: "grid", gap: ".6rem" }}>
      <div style={{ display: "flex", gap: ".4rem" }}>
        <button className={`btn ${kind === "task" ? "btn-accent" : ""}`} onClick={() => setKind("task")}><ListTodo size={15} /> Task</button>
        <button className={`btn ${kind === "issue" ? "btn-accent" : ""}`} onClick={() => setKind("issue")}><Bug size={15} /> Issue</button>
        <button className={`btn ${kind === "improvement" ? "btn-accent" : ""}`} onClick={() => setKind("improvement")}><Lightbulb size={15} /> Improvement</button>
      </div>
      {!presetProjectId && <ProjectPicker value={projectId} onChange={setProjectId} />}
      <input className="input" placeholder={`${kind === "task" ? "Task" : "Issue"} title`} value={title} onChange={(e) => setTitle(e.target.value)} />
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
        <FolderTree size={15} className="muted" />
        <input className="input" list="phd-modules" placeholder="Module / dir / section (optional) — pick or type" value={dirRef} onChange={(e) => setDirRef(e.target.value)} />
        <datalist id="phd-modules">
          {modules.map((m) => <option key={m.dir} value={m.dir}>{m.name}</option>)}
        </datalist>
      </div>
      <RichEditor value={body} onChange={setBody} placeholder={`Describe the ${kind}…  (type $ for shortcuts)`} />
      <button className="btn btn-accent" onClick={submit} disabled={busy} style={{ justifySelf: "start" }}><Send size={14} /> {busy ? "Raising…" : `Raise ${kind}`}</button>
    </div>
  );
}
