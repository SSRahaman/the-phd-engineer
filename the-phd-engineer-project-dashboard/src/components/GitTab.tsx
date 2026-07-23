"use client";
import { useEffect, useRef, useState } from "react";
import {
  GitBranch, GitCommitHorizontal, RefreshCw, ArrowDownToLine, ArrowUpFromLine,
  ExternalLink, TriangleAlert, Check, FileText, CircleAlert,
  History, GitPullRequest, GitMerge, CornerUpLeft, Plus, Send,
} from "lucide-react";
import { toast } from "./Toaster";
import { fmtTs } from "./../lib/fmt";

/*
  Git tab — the Pass-11 view over a project's local repo.
  On open it scans local state, then fetches the remote so `behind` is real and
  it can ALERT when there are commits to pull (the headline request). Pull is
  fast-forward-only; push uses the user's ambient git auth (no token stored).
  >>> RULE: mutating actions (pull/push) always confirm; nothing auto-mutates.
*/

interface Commit { hash: string; short: string; subject: string; author: string; date: string }
interface Status {
  isRepo: boolean; root?: string; branch?: string; detached?: boolean;
  remoteUrl?: string | null; host?: string | null; webUrl?: string | null; upstream?: string | null;
  ahead?: number; behind?: number; dirty?: boolean; changed?: { code: string; path: string }[];
  lastCommit?: Commit | null; fetched?: boolean; fetchError?: string | null; error?: string;
}
interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean }
interface Forge { host: string | null; owner: string | null; repo: string | null; configured: boolean; hint?: string; currentBranch?: string | null; webUrl?: string | null }

export function GitTab({ projectId }: { projectId: string }) {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState<null | "fetch" | "pull" | "push" | "travel" | "pr">(null);
  const [confirm, setConfirm] = useState<null | "pull" | "push">(null);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [travel, setTravel] = useState<string | null>(null);       // ref pending checkout-confirm
  const [forge, setForge] = useState<Forge | null>(null);
  const [prs, setPrs] = useState<Pr[]>([]);
  const [newPr, setNewPr] = useState<{ title: string; base: string; body: string } | null>(null);
  const lastBranch = useRef<string | null>(null);
  const didFetch = useRef(false);

  async function load() {
    const r = await fetch(`/api/projects/${projectId}/git`);
    if (r.ok) { const s: Status = await r.json(); setSt(s); if (s.branch) lastBranch.current = s.branch; }
  }
  const loadLog = () => fetch(`/api/projects/${projectId}/git/log`).then((r) => r.json()).then((d) => setCommits(d.commits || [])).catch(() => {});
  const loadPrs = () => fetch(`/api/projects/${projectId}/git/prs`).then((r) => r.json()).then((d) => { setForge(d.forge); setPrs(d.prs || []); }).catch(() => {});

  async function act(action: "fetch" | "pull" | "push") {
    setBusy(action); setConfirm(null);
    const r = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (d.status) { setSt(d.status); if (d.status.branch) lastBranch.current = d.status.branch; }
    if (action === "fetch") {
      if (d.status?.fetchError) toast(`Fetch: ${d.status.fetchError}`, "error");
      else if (d.status?.behind) toast(`${d.status.behind} commit${d.status.behind === 1 ? "" : "s"} to pull`, "info");
      else toast("Up to date with the remote.", "success");
    } else {
      toast(d.ok ? `${action === "pull" ? "Pulled" : "Pushed"} successfully.` : (d.output || "Action failed").slice(0, 160), d.ok ? "success" : "error");
    }
  }
  async function checkout(ref: string) {
    setBusy("travel"); setTravel(null);
    const r = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "checkout", ref }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (d.status) setSt(d.status);
    toast(d.ok ? `Now at ${ref.slice(0, 12)}.` : (d.output || "Checkout failed").slice(0, 160), d.ok ? "success" : "error");
  }
  async function submitPr() {
    if (!newPr?.title.trim() || !newPr.base.trim()) { toast("Title and base branch are required.", "error"); return; }
    setBusy("pr");
    const r = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pr-create", title: newPr.title, base: newPr.base, prBody: newPr.body }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (d.ok) { toast("Pull request opened.", "success"); setNewPr(null); loadPrs(); }
    else toast(d.error || "Could not open the PR.", "error");
  }
  async function merge(number: number) {
    setBusy("pr");
    const r = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pr-merge", number, method: "squash" }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (d.ok) { toast(`Merged #${number}.`, "success"); loadPrs(); load(); }
    else toast(d.error || "Merge failed.", "error");
  }

  // On open: scan local, then fetch the remote once so the "to pull" alert is real.
  useEffect(() => {
    (async () => {
      await load(); loadLog(); loadPrs();
      if (!didFetch.current) { didFetch.current = true; act("fetch"); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  if (!st) return <p className="muted" style={{ fontSize: ".85rem" }}>Reading git status…</p>;

  if (!st.isRepo) {
    return (
      <div className="card" style={{ padding: "1.4rem", display: "flex", gap: ".7rem", alignItems: "flex-start" }}>
        <CircleAlert size={18} className="muted" style={{ marginTop: 2 }} />
        <div>
          <strong style={{ fontSize: ".95rem" }}>Not a git repository</strong>
          <p className="muted" style={{ fontSize: ".82rem", marginTop: ".25rem" }}>{st.error || "Set the project's root path to a git repo to track it here."} Git is mandatory for a managed project — <code>git init</code> the codebase and add a remote.</p>
        </div>
      </div>
    );
  }

  const behind = st.behind ?? 0, ahead = st.ahead ?? 0;
  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {/* head: branch + remote + actions */}
      <div className="card" style={{ padding: "1rem", display: "flex", flexWrap: "wrap", gap: ".8rem", alignItems: "center" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: ".4rem", fontWeight: 650 }}>
          <GitBranch size={16} color="var(--accent)" /> {st.branch || (st.detached ? "detached HEAD" : "—")}
        </span>
        {st.upstream && <span className="chip" style={{ fontSize: ".68rem" }}>→ {st.upstream}</span>}
        {st.webUrl && <a href={st.webUrl} target="_blank" rel="noreferrer" className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }}>{st.host || "remote"} <ExternalLink size={12} /></a>}
        <span style={{ marginLeft: "auto", display: "flex", gap: ".4rem", flexWrap: "wrap" }}>
          <button className="btn" disabled={busy !== null} onClick={() => act("fetch")}><RefreshCw size={14} className={busy === "fetch" ? "spin" : ""} /> Check remote</button>
          <button className="btn" disabled={busy !== null || behind === 0} onClick={() => setConfirm("pull")} title={behind ? "" : "nothing to pull"}><ArrowDownToLine size={14} /> Pull{behind ? ` (${behind})` : ""}</button>
          <button className="btn" disabled={busy !== null || ahead === 0} onClick={() => setConfirm("push")} title={ahead ? "" : "nothing to push"}><ArrowUpFromLine size={14} /> Push{ahead ? ` (${ahead})` : ""}</button>
        </span>
      </div>

      {/* the "update available" alert — the headline signal */}
      {behind > 0 && (
        <div className="card phd-fade-in" style={{ padding: ".9rem 1rem", display: "flex", gap: ".7rem", alignItems: "center", border: "1px solid var(--warning, #d97706)", background: "color-mix(in srgb, #d97706 10%, transparent)" }}>
          <TriangleAlert size={18} color="#d97706" />
          <div style={{ flex: 1 }}>
            <strong style={{ fontSize: ".9rem" }}>{behind} commit{behind === 1 ? "" : "s"} to pull</strong>
            <span className="muted" style={{ fontSize: ".8rem", marginLeft: ".4rem" }}>the remote has changes you don&apos;t have yet.</span>
          </div>
          <button className="btn btn-accent" disabled={busy !== null} onClick={() => setConfirm("pull")}><ArrowDownToLine size={14} /> Pull now</button>
        </div>
      )}
      {confirm && (
        <div className="card phd-fade-in" style={{ padding: ".8rem 1rem", display: "flex", gap: ".6rem", alignItems: "center" }}>
          <span style={{ fontSize: ".85rem" }}>{confirm === "pull" ? "Pull (fast-forward only) from the remote?" : "Push your local commits to the remote?"}</span>
          <span style={{ marginLeft: "auto", display: "flex", gap: ".4rem" }}>
            <button className="btn btn-accent" onClick={() => act(confirm)}><Check size={14} /> Yes, {confirm}</button>
            <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
          </span>
        </div>
      )}

      {/* detached HEAD (after a time-travel) — offer the way back */}
      {st.detached && (
        <div className="card phd-fade-in" style={{ padding: ".9rem 1rem", display: "flex", gap: ".7rem", alignItems: "center", border: "1px solid var(--accent)", background: "color-mix(in srgb, var(--accent) 8%, transparent)" }}>
          <History size={17} color="var(--accent)" />
          <div style={{ flex: 1, fontSize: ".85rem" }}>You&apos;re time-travelling in <strong>detached HEAD</strong>{st.lastCommit ? <> at <code>{st.lastCommit.short}</code></> : ""}. Your branch is safe — return whenever you like.</div>
          {lastBranch.current && <button className="btn btn-accent" disabled={busy !== null} onClick={() => checkout(lastBranch.current!)}><CornerUpLeft size={14} /> Return to {lastBranch.current}</button>}
        </div>
      )}

      {/* status chips */}
      <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", fontSize: ".8rem" }}>
        <span className="chip">{ahead} ahead</span>
        <span className="chip">{behind} behind</span>
        <span className="chip" style={st.dirty ? { color: "#d97706", background: "color-mix(in srgb,#d97706 12%,transparent)" } : {}}>
          {st.dirty ? `${st.changed?.length} uncommitted` : "clean tree"}
        </span>
        {st.fetchError && <span className="muted" style={{ fontSize: ".72rem" }}>· remote check: {st.fetchError}</span>}
      </div>

      {/* last commit */}
      {st.lastCommit && (
        <div className="card" style={{ padding: ".8rem 1rem" }}>
          <div className="muted" style={{ fontSize: ".72rem", marginBottom: ".3rem", display: "inline-flex", alignItems: "center", gap: ".3rem" }}><GitCommitHorizontal size={13} /> Latest commit</div>
          <div style={{ fontSize: ".9rem", fontWeight: 550 }}>{st.lastCommit.subject}</div>
          <div className="muted" style={{ fontSize: ".74rem", marginTop: ".25rem" }}>
            <code>{st.lastCommit.short}</code> · {st.lastCommit.author} · {fmtTs(st.lastCommit.date)}
          </div>
        </div>
      )}

      {/* changed files */}
      {st.dirty && st.changed && st.changed.length > 0 && (
        <div className="card" style={{ padding: ".8rem 1rem" }}>
          <div className="muted" style={{ fontSize: ".72rem", marginBottom: ".4rem", display: "inline-flex", alignItems: "center", gap: ".3rem" }}><FileText size={13} /> Uncommitted changes</div>
          <div style={{ display: "grid", gap: ".2rem", maxHeight: 260, overflowY: "auto" }}>
            {st.changed.map((c) => (
              <div key={c.path} style={{ display: "flex", gap: ".5rem", fontSize: ".78rem", fontFamily: "ui-monospace, monospace" }}>
                <span style={{ width: 26, color: "var(--accent)", flexShrink: 0 }}>{c.code || "•"}</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.path}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* pull requests (authenticated forge — token from env, never stored) */}
      <div className="card" style={{ padding: ".8rem 1rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: ".4rem", marginBottom: ".6rem" }}>
          <GitPullRequest size={15} color="var(--accent)" />
          <strong style={{ fontSize: ".88rem" }}>Pull requests</strong>
          {forge?.configured && <button className="btn btn-ghost" style={{ marginLeft: "auto", padding: ".25rem .5rem", fontSize: ".76rem" }} disabled={busy !== null} onClick={() => setNewPr({ title: "", base: "main", body: "" })}><Plus size={13} /> New PR</button>}
        </div>
        {!forge ? <p className="muted" style={{ fontSize: ".8rem" }}>Checking…</p>
          : !forge.configured ? <p className="muted" style={{ fontSize: ".8rem" }}>{forge.hint}</p>
          : (
            <div style={{ display: "grid", gap: ".5rem" }}>
              {newPr && (
                <div className="card" style={{ padding: ".7rem", background: "var(--sunken)", display: "grid", gap: ".4rem" }}>
                  <input className="input" placeholder="PR title" value={newPr.title} onChange={(e) => setNewPr({ ...newPr, title: e.target.value })} />
                  <div style={{ display: "flex", gap: ".4rem", alignItems: "center", fontSize: ".78rem" }}>
                    <span className="muted">{forge.currentBranch || "current"} →</span>
                    <input className="input" style={{ width: 160 }} placeholder="base branch" value={newPr.base} onChange={(e) => setNewPr({ ...newPr, base: e.target.value })} />
                  </div>
                  <textarea className="input" rows={3} placeholder="Description (optional)" value={newPr.body} onChange={(e) => setNewPr({ ...newPr, body: e.target.value })} style={{ fontSize: ".82rem" }} />
                  <div style={{ display: "flex", gap: ".4rem" }}>
                    <button className="btn btn-accent" disabled={busy === "pr"} onClick={submitPr}><Send size={13} /> Open PR</button>
                    <button className="btn btn-ghost" onClick={() => setNewPr(null)}>Cancel</button>
                  </div>
                </div>
              )}
              {prs.length === 0 && !newPr ? <p className="muted" style={{ fontSize: ".8rem" }}>No open pull requests.</p>
                : prs.map((pr) => (
                  <div key={pr.number} style={{ display: "flex", gap: ".5rem", alignItems: "center", padding: ".4rem .1rem", borderBottom: "1px solid var(--line)" }}>
                    <span className="muted" style={{ fontFamily: "ui-monospace, monospace", fontSize: ".76rem" }}>#{pr.number}</span>
                    <a href={pr.url} target="_blank" rel="noreferrer" style={{ flex: 1, fontSize: ".84rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--accent)" }}>{pr.title}</a>
                    <span className="chip" style={{ fontSize: ".64rem" }}>{pr.head} → {pr.base}</span>
                    <button className="btn" style={{ padding: ".25rem .5rem", fontSize: ".74rem" }} disabled={busy === "pr"} onClick={() => merge(pr.number)}><GitMerge size={13} /> Merge</button>
                  </div>
                ))}
            </div>
          )}
      </div>

      {/* history — version travel */}
      {commits.length > 0 && (
        <div className="card" style={{ padding: ".8rem 1rem" }}>
          <div className="muted" style={{ fontSize: ".72rem", marginBottom: ".5rem", display: "inline-flex", alignItems: "center", gap: ".3rem" }}><History size={13} /> History — click a commit to time-travel</div>
          <div style={{ display: "grid", gap: ".1rem", maxHeight: 340, overflowY: "auto" }}>
            {commits.map((c) => {
              const here = st.lastCommit?.hash === c.hash;
              return (
                <div key={c.hash} className="phd-drive-row" style={{ display: "flex", gap: ".55rem", alignItems: "center", padding: ".4rem .5rem", borderRadius: 7, fontSize: ".8rem" }}>
                  <code style={{ fontSize: ".72rem", color: "var(--accent)", flexShrink: 0 }}>{c.short}</code>
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.subject}</span>
                  <span className="muted" style={{ fontSize: ".68rem", flexShrink: 0 }}>{c.author.split(" ")[0]} · {fmtTs(c.date)}</span>
                  {here ? <span className="chip" style={{ fontSize: ".62rem", flexShrink: 0 }}>HEAD</span>
                    : travel === c.hash
                      ? <span style={{ display: "flex", gap: ".2rem", flexShrink: 0 }}>
                          <button className="btn btn-accent" style={{ padding: "1px 6px", fontSize: ".66rem" }} disabled={busy !== null} onClick={() => checkout(c.hash)}>Travel?</button>
                          <button className="btn btn-ghost" style={{ padding: "1px 5px", fontSize: ".66rem" }} onClick={() => setTravel(null)}>×</button>
                        </span>
                      : <button className="btn btn-ghost" style={{ padding: "1px 7px", fontSize: ".66rem", flexShrink: 0 }} disabled={busy !== null} onClick={() => setTravel(c.hash)}>Travel here</button>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
