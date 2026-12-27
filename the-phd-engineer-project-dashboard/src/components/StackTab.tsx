"use client";
import { useMemo, useState } from "react";
import { ExternalLink, Pencil } from "lucide-react";
import { getBundledCheatsheet } from "@/lib/cheatsheets";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { recommendSkills } from "@/lib/stackSkills";
import { toast } from "./Toaster";
import { NoIndex } from "./project/NoIndex";
import { Badge } from "./ui/Badge";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { useFetched } from "./ui/useFetched";

/*
  Stack — every dependency the index found, with its version and a cheatsheet.

  >>> A cheatsheet written here overrides the bundled one for this project. It is tied to the
  version it was written for, because the advice that was right for v3 is often wrong for v4.
  >>> RULE: no editor before the project's own cheatsheets are here. It would open with the bundled text, and
  saving that would replace the stored one.
*/

interface Library { name: string; version: string; kind: string; url: string | null; source: string; dev: boolean }
interface Cheatsheet { id: string; library: string; content: string; version: string | null; updatedAt: string }
interface Tech { name: string; kind: string }

export function StackTab({ projectId, libraries, tech = [] }: { projectId: string; libraries: Library[]; tech?: Tech[] }) {
  const skills = useMemo(() => recommendSkills([...tech.map((t) => t.name), ...libraries.map((l) => l.name)]), [tech, libraries]);
  const { data: custom, failed, reload } = useFetched<Cheatsheet[]>(`/api/projects/${projectId}/cheatsheets`);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const q = query.trim().toLowerCase();
  const shown = libraries.filter((l) => !q || l.name.toLowerCase().includes(q));
  const groups: [string, Library[]][] = [
    ["Frameworks", shown.filter((l) => l.kind === "framework")],
    ["Libraries", shown.filter((l) => l.kind === "library" && !l.dev)],
    ["Tools", shown.filter((l) => l.kind === "tool" || (l.dev && l.kind !== "framework"))],
  ];

  async function save(lib: Library) {
    if (draft === null) return;
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/cheatsheets`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ library: lib.name, content: draft, version: lib.version }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast("The cheatsheet was not saved. Check the connection and try again.", "error"); return; }
    setDraft(null);
    reload();
  }

  return (
    <div className="stack">
      {skills.length > 0 && (
        <section className="panel" aria-labelledby="stack-skills">
          <header className="panel-header"><h2 id="stack-skills" className="section-title">Skills for this stack</h2></header>
          <ul className="list">
            {skills.map((s) => (
              <li key={s.skill} className="row">
                <span className="row-main">
                  <span className="row-title">{s.label}</span>
                  <span className="row-meta"><span className="mono">/{s.skill}</span><span>{s.purpose}</span></span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {libraries.length === 0 ? <NoIndex title="No dependencies have been reported yet." /> : (
        <>
          <div className="toolbar">
            <input className="input w-search" type="search" aria-label="Filter dependencies" placeholder="Filter dependencies" value={query} onChange={(e) => setQuery(e.target.value)} />
            <span className="meta">{shown.length} of {libraries.length}</span>
          </div>
          {failed && <LoadFailed what="The cheatsheets of this project" line {...failed} />}
          {groups.map(([label, libs]) => libs.length === 0 ? null : (
            <section key={label} className="stack-sm" aria-label={label}>
              <h2 className="section-title">{label} <span className="count">{libs.length}</span></h2>
              <ul className="list card">
                {libs.map((l) => {
                  const mine = custom?.find((c) => c.library === l.name) ?? null;
                  const bundled = getBundledCheatsheet(l.name);
                  const sheet = mine?.content || bundled;
                  const isOpen = open === l.name;
                  return (
                    <li key={l.name + l.source}>
                      <div className="row">
                        <span className="row-main">
                          <span className="row-title">{l.name}</span>
                          <span className="row-meta">
                            <span className="mono">{l.version}</span>
                            <span className="mono">{l.source}</span>
                            {mine && <Badge tone="accent">Own cheatsheet</Badge>}
                          </span>
                        </span>
                        <span className="row-end is-inline">
                          {l.url && <a className="icon-btn" href={l.url} target="_blank" rel="noreferrer" aria-label={`${l.name} in its registry, opens in a new tab`}><ExternalLink size={14} /></a>}
                          <button type="button" className="btn btn-sm" aria-expanded={isOpen} onClick={() => { setOpen(isOpen ? null : l.name); setDraft(null); }}>Cheatsheet</button>
                        </span>
                      </div>
                      {isOpen && (
                        <div className="row-detail stack-sm">
                          {draft !== null ? (
                            <>
                              <MarkdownEditor rows={12} placeholder={`Cheatsheet for ${l.name}`} value={draft} onChange={setDraft} />
                              <div className="cluster">
                                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(l)}>Save cheatsheet</button>
                                <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>
                              </div>
                            </>
                          ) : (
                            <>
                              {sheet ? <MarkdownViewer value={sheet} /> : custom && <p className="muted">No cheatsheet for this dependency.</p>}
                              <div className="cluster">
                                <button type="button" className="btn btn-sm" disabled={!custom} onClick={() => setDraft(mine?.content || bundled || `## ${l.name} ${l.version}\n- `)}><Pencil size={13} aria-hidden /> {mine ? "Edit" : "Write your own"}</button>
                                {mine && <span className="meta">Updated <RelativeTime iso={mine.updatedAt} />{mine.version ? `, written for ${mine.version}` : ""}</span>}
                                {!mine && bundled && <span className="meta">Bundled cheatsheet</span>}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
