"use client";
import { useEffect, useMemo, useState } from "react";
import { Package, Search, ExternalLink, BookOpen, Pencil, Check, Sparkles } from "lucide-react";
import { toast } from "./Toaster";
import { renderMarkdown } from "@/lib/markdown";
import { getBundledCheatsheet } from "@/lib/cheatsheets";
import { recommendSkills } from "@/lib/stackSkills";
import { fmtTs } from "@/lib/fmt";

/*
  The project's stack — every detected library WITH its version, plus a cheatsheet
  for each (a bundled default, or a version-specific one the AI/user writes). This
  is Pass 6: methods + cheatsheet + version, built on the indexer's dependency
  detection (`detectLibraries`). Custom cheatsheets override the bundled one.
*/

interface Library { name: string; version: string; kind: string; url: string | null; source: string; dev: boolean }
interface Cheatsheet { id: string; library: string; content: string; version: string | null; updatedAt: string }

interface Tech { name: string; kind: string }
export function StackTab({ projectId, libraries, tech = [] }: { projectId: string; libraries: Library[]; tech?: Tech[] }) {
  // Match the project's detected tech + libraries to the installed companion skills.
  const recommended = useMemo(() => recommendSkills([...tech.map((t) => t.name), ...libraries.map((l) => l.name)]), [tech, libraries]);
  const [custom, setCustom] = useState<Cheatsheet[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  useEffect(() => { fetch(`/api/projects/${projectId}/cheatsheets`).then((r) => r.json()).then(setCustom).catch(() => {}); }, [projectId]);
  const customFor = (lib: string) => custom.find((c) => c.library === lib) || null;

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => libraries.filter((l) => !q || l.name.toLowerCase().includes(q)), [libraries, q]);
  const groups: [string, Library[]][] = [
    ["Frameworks", shown.filter((l) => l.kind === "framework")],
    ["Libraries", shown.filter((l) => l.kind === "library" && !l.dev)],
    ["Tools / dev", shown.filter((l) => l.kind === "tool" || l.dev)],
  ];

  async function saveCheat(lib: string, version: string) {
    const res = await fetch(`/api/projects/${projectId}/cheatsheets`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ library: lib, content: draft, version }) });
    if (res.ok) { const cs: Cheatsheet = await res.json(); setCustom((p) => [...p.filter((c) => c.library !== lib), cs]); setEditing(null); toast("Cheatsheet saved", "success"); }
    else toast("could not save", "error");
  }

  const SkillsPanel = recommended.length === 0 ? null : (
    <div className="card" style={{ padding: "1rem", marginBottom: "1.1rem", border: "1px solid color-mix(in srgb, var(--accent) 35%, var(--line))" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".4rem", fontWeight: 650, fontSize: ".9rem" }}>
        <Sparkles size={16} color="var(--accent)" /> Recommended expertise for this stack
      </div>
      <p className="muted" style={{ fontSize: ".78rem", margin: ".25rem 0 .7rem" }}>Claude has dedicated skills for the tech detected here — it consults these while working on this project.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: ".5rem" }}>
        {recommended.map((s) => (
          <div key={s.skill} className="card" style={{ padding: ".6rem .7rem", background: "var(--surface)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontWeight: 600, fontSize: ".84rem" }}>{s.label}</div>
            <code style={{ fontSize: ".66rem", color: "var(--accent)" }}>/{s.skill}</code>
            <div className="muted" style={{ fontSize: ".74rem", marginTop: ".25rem" }}>{s.purpose}</div>
          </div>
        ))}
      </div>
    </div>
  );

  if (libraries.length === 0) return (
    <div>
      {SkillsPanel}
      <p className="muted">No libraries detected — set a root path and re-index (needs package.json / Cargo.toml / requirements.txt / go.mod).</p>
    </div>
  );

  return (
    <div>
      {SkillsPanel}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: ".9rem" }}>
        <p className="muted" style={{ fontSize: ".82rem" }}><strong>{libraries.length}</strong> dependencies detected with versions · each has a cheatsheet.</p>
        <div style={{ display: "flex", alignItems: "center", gap: ".3rem" }}>
          <Search size={14} className="muted" />
          <input className="input" style={{ width: 180, padding: ".35rem .5rem" }} placeholder="filter libraries…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>

      {groups.map(([label, libs]) => libs.length === 0 ? null : (
        <div key={label} style={{ marginBottom: "1.1rem" }}>
          <div className="muted" style={{ fontSize: ".76rem", fontWeight: 600, marginBottom: ".4rem" }}>{label}</div>
          <div style={{ display: "grid", gap: ".4rem" }}>
            {libs.map((l) => {
              const cust = customFor(l.name);
              const bundled = getBundledCheatsheet(l.name);
              const sheet = cust?.content || bundled;
              const isOpen = open === l.name;
              return (
                <div key={l.name + l.source} className="card" style={{ padding: ".6rem .75rem" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: ".5rem" }}>
                    <Package size={15} color="var(--accent)" />
                    <span style={{ fontWeight: 600, fontSize: ".9rem" }}>{l.name}</span>
                    <span className="chip" style={{ fontFamily: "ui-monospace, monospace" }}>v{l.version}</span>
                    {l.url && <a href={l.url} target="_blank" rel="noreferrer" className="muted" title="Open registry"><ExternalLink size={12} /></a>}
                    <span className="muted" style={{ fontSize: ".7rem" }}>{l.source}</span>
                    <button className="btn btn-ghost" style={{ marginLeft: "auto", padding: ".2rem .45rem", fontSize: ".76rem", color: sheet ? "var(--accent)" : "var(--muted)" }}
                      onClick={() => { setOpen(isOpen ? null : l.name); setEditing(null); }}>
                      <BookOpen size={13} /> {sheet ? (isOpen ? "Hide" : "Cheatsheet") : (isOpen ? "Hide" : "Add cheatsheet")}{cust && <span className="chip" style={{ marginLeft: ".3rem" }}>custom</span>}
                    </button>
                  </div>
                  {isOpen && (
                    <div style={{ marginTop: ".6rem", borderTop: "1px solid var(--line)", paddingTop: ".6rem" }}>
                      {editing === l.name ? (
                        <div style={{ display: "grid", gap: ".5rem" }}>
                          <textarea className="input" rows={10} style={{ fontFamily: "ui-monospace, monospace", fontSize: ".82rem" }} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`## ${l.name} v${l.version}\n- key method…`} />
                          <div style={{ display: "flex", gap: ".4rem" }}>
                            <button className="btn btn-accent" onClick={() => saveCheat(l.name, l.version)}><Check size={14} /> Save cheatsheet</button>
                            <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          {sheet ? <div className="phd-rich" style={{ fontSize: ".85rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(sheet) }} /> : <p className="muted" style={{ fontSize: ".82rem" }}>No cheatsheet yet.</p>}
                          <div style={{ display: "flex", alignItems: "center", gap: ".6rem", marginTop: ".5rem" }}>
                            <button className="btn btn-ghost" style={{ fontSize: ".76rem" }} onClick={() => { setEditing(l.name); setDraft(cust?.content || bundled || `## ${l.name} v${l.version}\n- `); }}>
                              <Pencil size={13} /> {cust ? "Edit" : "Write"} custom cheatsheet (for v{l.version})
                            </button>
                            {cust && <span className="muted" style={{ fontSize: ".7rem" }}>updated {fmtTs(cust.updatedAt)}{cust.version ? ` · for v${cust.version}` : ""}</span>}
                            {!cust && bundled && <span className="muted" style={{ fontSize: ".7rem" }}>showing the bundled cheatsheet</span>}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
