"use client";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink, GitBranch, GitMerge, GitPullRequest, Laptop, RefreshCw } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { fmtTs } from "@/lib/fmt";

/*
  Git — what each of your machines last reported, and the pull requests on the forge.

  >>> WHY there are no fetch / pull / push / commit buttons: those run `git` in a working tree,
  and the working tree is on your machine, not on this server. Claude does them in the terminal it
  already has; the device agent then pushes a fresh snapshot (the Claude Code hooks do it after
  every turn), so this tab catches up on its own. What still lives here is the part of git that is
  on the network: opening and merging pull requests.
*/

interface Commit { hash: string; short: string; subject: string; author: string; date: string }
interface Repo {
  app: string | null; root: string | null; branch: string | null; detached: boolean; upstream: string | null;
  webUrl: string | null; ahead: number; behind: number; fetchedAt: string | null; dirty: boolean;
  changed: { code: string; path: string }[]; changedCount: number; lastCommit: Commit | null; log: Commit[];
}
interface DeviceGit { deviceId: string; deviceName: string | null; at: string; repo: Repo }
interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean }
interface Cred { id: string; label: string; host: string; username: string | null; tokenTail: string }
interface Forge { host: string | null; webUrl: string | null; currentBranch: string | null; configured: boolean; tokenLabel: string | null; assigned: Cred | null; availableCredentials: Cred[]; hint?: string }

export function GitTab({ projectId, app }: { projectId: string; app?: string | null }) {
  const [devices, setDevices] = useState<DeviceGit[] | null>(null);
  const [how, setHow] = useState("");
  const [webUrl, setWebUrl] = useState<string | null>(null);
  const [forge, setForge] = useState<Forge | null>(null);
  const [prs, setPrs] = useState<Pr[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [newPr, setNewPr] = useState({ title: "", base: "main" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const q = app ? `?app=${encodeURIComponent(app)}` : "";

  const load = useCallback(async () => {
    const [g, p] = await Promise.all([
      fetch(`/api/projects/${projectId}/git${q}`).then((r) => r.json()).catch(() => null),
      fetch(`/api/projects/${projectId}/git/prs${q}`).then((r) => r.json()).catch(() => null),
    ]);
    setDevices(g?.devices ?? []); setHow(g?.how ?? ""); setWebUrl(g?.repo?.webUrl ?? null);
    setForge(p?.forge ?? null); setPrs(p?.prs ?? []);
  }, [projectId, q]);
  useEffect(() => { void load(); }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setMsg("");
    const r = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, app: app ?? undefined }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok ? done : j.error || "That did not work.");
    if (r.ok) void load();
  }
  async function assign(credentialId: string) {
    await fetch(`/api/projects/${projectId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ forgeCredentialId: credentialId }) });
    void load();
  }

  if (!devices) return <p className="muted">Loading…</p>;
  return (
    <div className="stack">
      <section className="card pad">
        <header className="row between">
          <h3 className="h3"><Laptop size={15} /> Checkouts</h3>
          <span className="row">
            {webUrl && <a className="btn btn-ghost" href={webUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Repository</a>}
            <button className="btn btn-ghost" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={14} /></button>
          </span>
        </header>
        {devices.length === 0 && <p className="muted">{how}</p>}
        <ul className="list">
          {devices.map((d) => (
            <li key={d.deviceId} className="list-row">
              <button className="row-main" onClick={() => setOpen(open === d.deviceId ? null : d.deviceId)} aria-expanded={open === d.deviceId}>
                <span className="row wrap">
                  <strong>{d.deviceName ?? "A device"}</strong>
                  <span className="chip"><GitBranch size={12} /> {d.repo.detached ? "detached" : d.repo.branch ?? "—"}</span>
                  {d.repo.ahead > 0 && <span className="chip"><ArrowUp size={12} /> {d.repo.ahead} to push</span>}
                  {d.repo.behind > 0 && <span className="chip chip-warn"><ArrowDown size={12} /> {d.repo.behind} to pull</span>}
                  {d.repo.dirty ? <span className="chip chip-warn">{d.repo.changedCount} changed</span> : <span className="chip chip-ok">clean</span>}
                </span>
                <span className="muted small">reported {fmtTs(d.at)}{d.repo.lastCommit ? ` · ${d.repo.lastCommit.short} ${d.repo.lastCommit.subject}` : ""}</span>
              </button>
              {open === d.deviceId && (
                <div className="row-detail">
                  {d.repo.root && <p className="muted small"><code>{d.repo.root}</code></p>}
                  {d.repo.changed.length > 0 && (
                    <ul className="mono-list">{d.repo.changed.map((f) => <li key={f.path}><span className="code-tag">{f.code}</span> {f.path}</li>)}</ul>
                  )}
                  {d.repo.log.length > 0 && (
                    <ol className="mono-list">{d.repo.log.slice(0, 20).map((c) => <li key={c.hash}><span className="muted">{c.short}</span> {c.subject} <span className="muted">— {c.author}</span></li>)}</ol>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card pad">
        <header className="row between"><h3 className="h3"><GitPullRequest size={15} /> Pull requests</h3>{forge?.tokenLabel && <span className="muted small">using {forge.tokenLabel}</span>}</header>
        {forge?.hint && <p className="muted">{forge.hint}</p>}
        {forge && forge.availableCredentials.length > 0 && (
          <label className="field">
            <span className="field-label">Credential</span>
            <Dropdown value={forge.assigned?.id ?? ""} onChange={(v) => void assign(v)}
              options={[{ value: "", label: "None" }, ...forge.availableCredentials.map((c) => ({ value: c.id, label: `${c.label} (${c.host}${c.username ? ` · ${c.username}` : ""} · …${c.tokenTail})` }))]} />
          </label>
        )}
        <ul className="list">
          {prs.map((p) => (
            <li key={p.number} className="list-row row between">
              <a href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title} <span className="muted small">{p.head} → {p.base} · {p.author}{p.draft ? " · draft" : ""}</span></a>
              <button className="btn" disabled={busy} onClick={() => void act({ action: "pr-merge", number: p.number, method: "squash" }, `Merged #${p.number}.`)}><GitMerge size={14} /> Squash and merge</button>
            </li>
          ))}
          {forge?.configured && prs.length === 0 && <li className="muted">No open pull requests.</li>}
        </ul>
        {forge?.configured && (
          <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void act({ action: "pr-create", title: newPr.title, base: newPr.base }, "Pull request opened."); }}>
            <input className="input grow" placeholder={`Title — from ${forge.currentBranch ?? "the current branch"}`} value={newPr.title} onChange={(e) => setNewPr({ ...newPr, title: e.target.value })} />
            <input className="input" style={{ width: "8rem" }} aria-label="Base branch" value={newPr.base} onChange={(e) => setNewPr({ ...newPr, base: e.target.value })} />
            <button className="btn btn-accent" type="submit" disabled={busy || !newPr.title.trim()}>Open pull request</button>
          </form>
        )}
        {msg && <p role="status" className="small">{msg}</p>}
      </section>
    </div>
  );
}
