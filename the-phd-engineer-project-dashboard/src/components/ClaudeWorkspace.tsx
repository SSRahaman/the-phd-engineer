"use client";
import { useCallback, useEffect, useState } from "react";
import { MessageSquare, Brain, Sparkles, ArrowLeft, FileText, Clock, User, Bot, FolderGit2, Search, X, Tag, Pencil, Copy, Star } from "lucide-react";
import { renderMarkdown } from "@/lib/markdown";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { fmtTs, humanBytes } from "@/lib/fmt";

/*
  Browser for a `.claude` workspace (Sessions / Memory / Skills). Used two ways: the
  left-sidebar `/claude` page (global ~/.claude) and a project's `.claude` tab (its own
  folder). Reuses the house markdown renderer + tab idiom.

  >>> The `.claude` FOLDER is still never written to — Claude Code owns it and the scanner is
  read-only by restriction. The one thing a person can change here is the NAME they give a
  session, and that is stored in this app's own database keyed by the session uuid. A session
  with no name shows its uuid, exactly as before.

  >>> WHY a name at all: the list is hundreds of rows of `dd268e53-8ec1-…`, indistinguishable
  without opening each one. Search covers the name, the folder the session RAN IN, and the uuid,
  because those are the three things a person actually remembers about a past session.
*/

type Session = { id: string; project: string; projectPath?: string | null; rel: string; size: number; mtime: string; name?: string | null; starred?: boolean };
type Memory = { name: string; project: string; rel: string };
type Skill = { name: string; description: string; rel: string };
type Scan = { root: string; exists: boolean; sessions: Session[]; memory: Memory[]; skills: Skill[] };
type Turn = { role: string; text: string };
type Open = { title: string; sub?: string; rel: string; kind: "session" | "md" };

const TABS = [
  { id: "sessions", label: "Sessions", icon: MessageSquare },
  // Favourites is the same list, narrowed to what you starred — for the handful you come back
  // to constantly and want one click away, with nothing to type.
  { id: "favourites", label: "Favourites", icon: Star },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "skills", label: "Skills", icon: Sparkles },
] as const;

// The projects/<encoded>/ dir names encode the real path — make them a touch more readable.
/*
  Show the folder a session ran in.
  >>> The encoded directory name is AMBIGUOUS — Claude Code turns both "/" and " " into "-",
  so decoding hyphens back to slashes mangles any path with a space. Prefer the real `cwd`
  the scanner read out of the transcript; only fall back to the lossy decode when it is absent.
*/
const prettyProject = (p: string, realPath?: string | null) =>
  realPath || p.replace(/^-/, "/").replace(/-/g, "/").replace(/\/\//g, "-");

/*
  The command that picks a past session back up in the terminal. Copying it is the whole point of
  finding a session here: the uuid is the one thing you cannot retype from memory.
*/
const resumeCommand = (sessionId: string) => `claude --resume ${sessionId}`;
async function copyResume(sessionId: string) {
  const cmd = resumeCommand(sessionId);
  try { await navigator.clipboard.writeText(cmd); toast(`Copied “${cmd}”`, "success"); }
  catch { toast(`Copy it manually: ${cmd}`, "warning"); }
}

/** Group sessions by their project folder, keeping the newest-first order (groups by recency). */
function groupByProject(sessions: Session[]): [string, Session[]][] {
  const map = new Map<string, Session[]>();
  for (const s of sessions) {
    const arr = map.get(s.project) ?? [];
    if (!map.has(s.project)) map.set(s.project, arr);
    arr.push(s);
  }
  return [...map.entries()];
}

export function ClaudeWorkspace({ scope, projectId }: { scope: "global" | "project"; projectId?: string }) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("sessions");
  const [open, setOpen] = useState<Open | null>(null);
  const [query, setQuery] = useState("");
  const qs = scope === "project" ? `scope=project&id=${projectId}` : "scope=global";

  const load = useCallback(() => {
    fetch(`/api/claude?${qs}`).then((r) => r.json()).then(setScan)
      .catch(() => setScan({ root: "", exists: false, sessions: [], memory: [], skills: [] }));
  }, [qs]);
  useEffect(() => { setScan(null); setOpen(null); setQuery(""); load(); }, [qs, load]);

  /** Mark a session (name and/or star), then re-scan. Marks live in our DB, never in .claude. */
  const mark = useCallback(async (s: Session, body: { name?: string; starred?: boolean }, said: string) => {
    const res = await fetch(`/api/claude/sessions/${encodeURIComponent(s.id)}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (res.ok) { toast(said, "success"); load(); }
    else toast((await res.json().catch(() => ({}))).error || "Couldn't save that.", "error");
  }, [load]);
  const rename = (s: Session, name: string) => mark(s, { name }, name ? `Named “${name}”.` : "Name cleared.");
  const star = (s: Session) => mark(s, { starred: !s.starred }, s.starred ? "Removed from Favourites." : "Added to Favourites.");

  if (!scan) return <p className="muted" style={{ fontSize: ".85rem" }}>Scanning the .claude workspace…</p>;
  if (!scan.exists) return (
    <div className="card" style={{ padding: "1.5rem", textAlign: "center" }}>
      <FolderGit2 size={24} color="var(--muted)" />
      <p className="muted" style={{ marginTop: ".5rem", fontSize: ".85rem" }}>No <code>.claude</code> folder found{scan.root ? <> at <code>{scan.root}</code></> : ""}.</p>
    </div>
  );

  if (open) return <Viewer open={open} qs={qs} onBack={() => setOpen(null)} />;

  /*
    Match on the three things a person remembers about a past session: the NAME they gave it,
    the FOLDER it ran in, and its uuid. The path is matched on the REAL cwd when we have it
    (prettyProject), not the ambiguous encoded directory name.
  */
  const q = query.trim().toLowerCase();
  const matches = (s: Session) => !q
    || (s.name ?? "").toLowerCase().includes(q)
    || prettyProject(s.project, s.projectPath).toLowerCase().includes(q)
    || s.id.toLowerCase().includes(q);
  // Favourites is the same list narrowed to the starred ones, so search works identically on both.
  const pool = tab === "favourites" ? scan.sessions.filter((s) => s.starred) : scan.sessions;
  const shown = pool.filter(matches);

  const counts = {
    sessions: scan.sessions.length,
    favourites: scan.sessions.filter((s) => s.starred).length,
    memory: scan.memory.length,
    skills: scan.skills.length,
  };
  return (
    <div>
      <p className="muted" style={{ fontSize: ".78rem", marginBottom: ".75rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{scan.root}</p>
      <nav style={{ display: "flex", gap: ".25rem", borderBottom: "1px solid var(--line)", marginBottom: "1rem" }}>
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)} className="btn btn-ghost"
            style={{ borderRadius: 0, borderBottom: tab === id ? "2px solid var(--accent)" : "2px solid transparent", color: tab === id ? "var(--ink)" : "var(--muted)", fontWeight: tab === id ? 650 : 500 }}>
            <Icon size={14} /> {label} <span className="chip">{counts[id]}</span>
          </button>
        ))}
        {/* Sessions are the only list long enough to need finding — hundreds of uuids. */}
        {(tab === "sessions" || tab === "favourites") && pool.length > 0 && (
          <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: ".35rem", paddingBottom: ".3rem" }}>
            <Search size={13} className="muted" />
            <input className="input" placeholder="Search name, path or id…" value={query} onChange={(e) => setQuery(e.target.value)}
              style={{ fontSize: ".78rem", padding: ".3rem .55rem", width: 230 }} />
            {q && <button className="btn btn-ghost" style={{ padding: ".2rem .4rem" }} title="Clear" onClick={() => setQuery("")}><X size={13} /></button>}
          </span>
        )}
      </nav>

      {(tab === "sessions" || tab === "favourites") && (pool.length === 0 ? (
        tab === "favourites"
          ? <p className="muted" style={{ fontSize: ".82rem", padding: ".5rem .2rem" }}>Nothing starred yet — hit the ☆ on any session to keep it here.</p>
          : <Empty what="sessions" />
      ) : (
        // Grouped by project folder, so a person finds a project's sessions at a glance.
        // Filtered by name / path / uuid — a group with nothing left in it drops out entirely.
        shown.length === 0 ? <p className="muted" style={{ fontSize: ".82rem", padding: ".5rem .2rem" }}>No session matches “{query.trim()}” — try part of a name, a folder path, or an id.</p> : (
        <div style={{ display: "grid", gap: "1.1rem" }}>
          {groupByProject(shown).map(([project, list]) => (
            <div key={project}>
              <div className="muted" style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".74rem", fontWeight: 600, marginBottom: ".4rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>
                <FolderGit2 size={12} /> {prettyProject(project, list[0]?.projectPath)} <span className="chip" style={{ fontFamily: "inherit" }}>{list.length}</span>
              </div>
              <div style={{ display: "grid", gap: ".4rem" }}>
                {list.map((s) => (
                  /* The row opens the transcript; the naming controls sit beside it rather than
                     inside it, so clicking "Name" can never be mistaken for opening the session. */
                  <div key={s.rel} className="card phd-drive-card" style={{ padding: ".5rem .7rem", display: "flex", alignItems: "center", gap: ".45rem", flexWrap: "wrap" }}>
                    <button onClick={() => setOpen({ title: s.name || s.id, sub: prettyProject(s.project, s.projectPath), rel: s.rel, kind: "session" })}
                      className="btn btn-ghost" style={{ padding: 0, flex: "1 1 240px", minWidth: 0, textAlign: "left", display: "flex", alignItems: "center", gap: ".4rem", cursor: "pointer", background: "none" }}>
                      <MessageSquare size={13} color="var(--accent)" />
                      {s.name
                        ? <span style={{ minWidth: 0 }}>
                            <span style={{ fontSize: ".82rem", fontWeight: 600 }}>{s.name}</span>
                            <code className="muted" style={{ fontSize: ".66rem", display: "block", wordBreak: "break-all" }}>{s.id}</code>
                          </span>
                        : <code style={{ fontSize: ".74rem", fontWeight: 600, wordBreak: "break-all" }}>{s.id}</code>}
                    </button>
                    <span className="muted" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".25rem" }}><Clock size={10} /> {fmtTs(s.mtime)} · {humanBytes(s.size)}</span>
                    <button className="btn btn-ghost" style={{ padding: ".2rem .35rem" }}
                      title={s.starred ? "Remove from Favourites" : "Star this session — it shows in Favourites"}
                      onClick={() => star(s)}>
                      <Star size={14} className={s.starred ? undefined : "muted"}
                        color={s.starred ? "var(--warn)" : undefined} fill={s.starred ? "var(--warn)" : "none"} />
                    </button>
                    <button className="btn btn-ghost" style={{ padding: ".2rem .45rem", fontSize: ".72rem" }}
                      title={`Copy "${resumeCommand(s.id)}" — paste it in a terminal to pick this session back up`}
                      onClick={() => copyResume(s.id)}>
                      <Copy size={12} /> Resume
                    </button>
                    <PromptButton onSubmit={(v) => rename(s, v)} defaultValue={s.name ?? ""} placeholder="Name this session…" submitLabel="Save"
                      title={s.name ? "Rename this session" : "Give this session a name you'll recognise"}
                      style={{ padding: ".2rem .45rem", fontSize: ".72rem" }}>
                      {s.name ? <><Pencil size={12} /> Rename</> : <><Tag size={12} /> Name</>}
                    </PromptButton>
                    {s.name && (
                      <button className="btn btn-ghost" style={{ padding: ".2rem .35rem" }} title="Clear the name" onClick={() => rename(s, "")}>
                        <X size={13} className="muted" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )))}

      {tab === "memory" && (scan.memory.length === 0 ? <Empty what="memory notes" /> : (
        <div style={{ display: "grid", gap: ".4rem" }}>
          {scan.memory.map((m) => (
            <button key={m.rel} className="card phd-drive-card" onClick={() => setOpen({ title: m.name, sub: prettyProject(m.project), rel: m.rel, kind: "md" })}
              style={{ padding: ".55rem .7rem", textAlign: "left", width: "100%", cursor: "pointer", display: "flex", alignItems: "center", gap: ".45rem" }}>
              <Brain size={14} color="var(--accent)" />
              <span style={{ fontSize: ".84rem", fontWeight: 550 }}>{m.name}</span>
              <span className="muted" style={{ fontSize: ".7rem", marginLeft: "auto", fontFamily: "ui-monospace, monospace" }}>{prettyProject(m.project)}</span>
            </button>
          ))}
        </div>
      ))}

      {tab === "skills" && (scan.skills.length === 0 ? <Empty what="skills" /> : (
        <div style={{ display: "grid", gap: ".4rem" }}>
          {scan.skills.map((sk) => (
            <button key={sk.rel} className="card phd-drive-card" onClick={() => setOpen({ title: sk.name, rel: sk.rel, kind: "md" })}
              style={{ padding: ".6rem .75rem", textAlign: "left", width: "100%", cursor: "pointer" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem" }}>
                <Sparkles size={13} color="var(--accent)" /> <strong style={{ fontSize: ".85rem" }}>{sk.name}</strong>
              </div>
              {sk.description && <div className="muted" style={{ fontSize: ".76rem", marginTop: ".25rem", lineHeight: 1.4 }}>{sk.description}</div>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function Empty({ what }: { what: string }) {
  return <p className="muted" style={{ fontSize: ".82rem", padding: ".5rem .2rem" }}>No {what} found here.</p>;
}

function Viewer({ open, qs, onBack }: { open: Open; qs: string; onBack: () => void }) {
  const [turns, setTurns] = useState<Turn[] | null>(null);
  const [md, setMd] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch(`/api/claude/file?${qs}&rel=${encodeURIComponent(open.rel)}`).then((x) => x.json()).catch(() => null);
    if (!r) { setMd("_Could not read that file._"); return; }
    setTruncated(!!r.truncated);
    if (open.kind === "session") setTurns(r.turns || []);
    else setMd(r.content ?? "");
  }, [qs, open]);
  useEffect(() => { setTurns(null); setMd(null); load(); }, [load]);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", marginBottom: ".75rem", flexWrap: "wrap" }}>
        <button className="btn btn-ghost" style={{ padding: ".3rem .55rem" }} onClick={onBack}><ArrowLeft size={15} /> Back</button>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 650, fontSize: ".9rem", display: "flex", alignItems: "center", gap: ".35rem" }}>
            {open.kind === "session" ? <MessageSquare size={14} color="var(--accent)" /> : <FileText size={14} color="var(--accent)" />}
            <code style={{ wordBreak: "break-all" }}>{open.title}</code>
          </div>
          {open.sub && <div className="muted" style={{ fontSize: ".72rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{open.sub}</div>}
        </div>
      </div>
      {truncated && <p className="muted" style={{ fontSize: ".74rem", marginBottom: ".5rem" }}>Showing the start — the file is large and was truncated.</p>}

      {open.kind === "session" ? (
        turns === null ? <p className="muted" style={{ fontSize: ".82rem" }}>Loading transcript…</p> :
        turns.length === 0 ? <Empty what="readable turns" /> : (
          <div style={{ display: "grid", gap: ".5rem" }}>
            {turns.map((t, i) => {
              const mine = t.role === "user";
              return (
                <div key={i} style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start" }}>
                  <div style={{ maxWidth: "min(760px, 90%)" }}>
                    <div className="muted" style={{ fontSize: ".68rem", display: "flex", alignItems: "center", gap: ".25rem", marginBottom: ".15rem", flexDirection: mine ? "row-reverse" : "row" }}>
                      {mine ? <User size={10} /> : <Bot size={10} />} {mine ? "You" : "Claude"}
                    </div>
                    <div className="phd-rich" style={{ fontSize: ".82rem", whiteSpace: "pre-wrap", padding: ".55rem .75rem", borderRadius: 12, background: mine ? "color-mix(in srgb, var(--accent) 10%, transparent)" : "var(--surface)", border: `1px solid ${mine ? "color-mix(in srgb, var(--accent) 28%, transparent)" : "var(--line)"}` }}>{t.text}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        md === null ? <p className="muted" style={{ fontSize: ".82rem" }}>Loading…</p> :
        <div className="phd-rich card" style={{ padding: "1rem 1.15rem", fontSize: ".86rem" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(md) }} />
      )}
    </div>
  );
}
