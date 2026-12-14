"use client";
import { useState } from "react";
import { ExternalLink, GitMerge } from "lucide-react";
import type { GitRepoState } from "@/lib/deviceData";
import { plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { StatusDot } from "./ui/StatusDot";
import { useFetched } from "./ui/useFetched";

/*
  Git — what each of your machines last reported, and the pull requests on the forge.

  >>> WHY there is no fetch / pull / push / checkout / commit here: those run `git` in a working
  tree, and the working tree is on your machine, not on this server. Claude does them in the
  terminal it already has; the device then pushes a fresh snapshot (the Claude Code hooks do it
  after every turn), and this tab follows the live feed. What stays here is the part of git that
  lives on the network: opening and merging pull requests.

  >>> One block per device, each with its age. The same project is checked out on several machines
  that genuinely differ; a single merged view would be wrong for all of them.
*/

interface DeviceGit { deviceId: string; deviceName: string | null; at: string; repo: GitRepoState }
interface GitAnswer { repo: { webUrl: string | null }; devices: DeviceGit[] }
interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean }
interface Cred { id: string; label: string; host: string; apiOrigin?: string | null; username: string | null; tokenTail: string }
/* Only an admin gets the vault (ids included) to choose from; anyone else sees the assigned credential's name and provider. */
interface Forge {
  host: string | null; webUrl: string | null; repoUrl: string | null; currentBranch: string | null;
  /** A token is there for this repository. */
  configured: boolean;
  /** This caller may open and merge with it (the server's own token needs an admin). */
  canAct?: boolean;
  tokenLabel: string | null; assigned: (Partial<Cred> & { label: string; host: string }) | null; availableCredentials: Cred[]; hint?: string;
}
interface PrAnswer { forge: Forge; prs: Pr[]; error?: string }

const JSON_HEADERS = { "content-type": "application/json" };
const PUBLIC_API = ["https://api.github.com", "https://gitlab.com"];
/** The provider, or the server's name for a credential bound to a self-hosted GitLab. */
const whereOf = (c: Cred) => (c.apiOrigin && !PUBLIC_API.includes(c.apiOrigin) ? c.apiOrigin.replace(/^https:\/\//, "") : c.host);

function Device({ d }: { d: DeviceGit }) {
  const r = d.repo;
  const name = d.deviceName ?? "A device";
  return (
    <section className="panel" aria-label={name}>
      <header className="panel-header">
        <h2 className="section-title">{name}</h2>
        <span className="meta">Reported <RelativeTime iso={d.at} /></span>
      </header>
      {!r.isRepo ? <p className="muted">This folder is not a git repository on that device.</p> : (
        <div className="stack">
          <dl className="facts">
            <dt>Branch</dt>
            <dd>{r.detached ? "Detached HEAD" : <span className="mono">{r.branch ?? "Unknown"}</span>}{r.upstream && <span className="meta"> tracking {r.upstream}</span>}</dd>
            <dt>Working tree</dt>
            <dd>{r.dirty ? <StatusDot tone="warn" label={`${plural(r.changedCount, "file")} changed`} /> : <StatusDot tone="ok" label="Clean" />}</dd>
            <dt>To push</dt>
            <dd>{r.ahead > 0 ? plural(r.ahead, "commit") : "Nothing"}</dd>
            <dt>To pull</dt>
            <dd>{r.behind > 0 ? plural(r.behind, "commit") : "Nothing"}{r.fetchedAt && <span className="meta"> as of the fetch <RelativeTime iso={r.fetchedAt} /></span>}</dd>
            {r.lastCommit && (
              <>
                <dt>Last commit</dt>
                <dd><span className="mono">{r.lastCommit.short}</span> {r.lastCommit.subject}<span className="meta"> by {r.lastCommit.author}{r.lastCommit.date && <>, <RelativeTime iso={r.lastCommit.date} /></>}</span></dd>
              </>
            )}
            {r.root && <><dt>Folder</dt><dd className="mono">{r.root}</dd></>}
          </dl>
          {r.changed.length > 0 && (
            <details>
              <summary className="link">Changed files ({r.changedCount})</summary>
              <ul className="mono-list">
                {r.changed.map((f) => <li key={f.path}><span className="code">{f.code}</span> {f.path}</li>)}
                {r.changedCount > r.changed.length && <li className="muted">and {r.changedCount - r.changed.length} more</li>}
              </ul>
            </details>
          )}
          {r.log.length > 0 && (
            <details>
              <summary className="link">Recent commits ({r.log.length})</summary>
              <ol className="mono-list">{r.log.map((c) => <li key={c.hash}><span className="muted">{c.short}</span> {c.subject} <span className="muted">{c.author}</span></li>)}</ol>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

export function GitTab({ projectId, app }: { projectId: string; app?: string | null }) {
  const q = app ? `?app=${encodeURIComponent(app)}` : "";
  const git = useFetched<GitAnswer>(`/api/projects/${projectId}/git${q}`);
  const pulls = useFetched<PrAnswer>(`/api/projects/${projectId}/git/prs${q}`);
  const [newPr, setNewPr] = useState({ title: "", base: "main" });
  const [busy, setBusy] = useState(false);
  useLive({ areas: ["git", "index"], projectId }, () => { git.reload(); pulls.reload(); });

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true);
    const res = await fetch(`/api/projects/${projectId}/git`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ ...body, app: app ?? undefined }) }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    setBusy(false);
    if (!res?.ok) { toast(answer?.error || "That did not go through. Check the connection and try again.", "error"); return; }
    toast(done, "success");
    setNewPr((p) => ({ ...p, title: "" }));
    pulls.reload();
  }
  /*
    >>> RULE (security review, round two): a credential is used on the project's own repository
    address only. Choosing one sends the repository this tab shows with it — the project's own, or
    else the one its device reported — so the repository is pinned at the moment the admin chooses,
    and a later device report cannot move it.
  */
  async function assign(credentialId: string, repoShown: string | null) {
    const body = credentialId && repoShown ? { forgeCredentialId: credentialId, repoUrl: repoShown } : { forgeCredentialId: credentialId };
    const res = await fetch(`/api/projects/${projectId}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) }).catch(() => null);
    const answer = res && !res.ok ? ((await res.json().catch(() => null)) as { error?: string } | null) : null;
    if (!res?.ok) toast(answer?.error || "The credential was not changed. Try again.", "error");
    git.reload();
    pulls.reload();
  }

  if (git.data === undefined) return <Spinner label="Loading git" />;
  const devices = git.data?.devices ?? [];
  const webUrl = git.data?.repo.webUrl ?? null;
  const forge = pulls.data?.forge ?? null;
  const prs = pulls.data?.prs ?? [];
  const canAct = !!forge?.configured && forge.canAct !== false;
  const repoShown = forge?.repoUrl || forge?.webUrl || webUrl;
  // The assigned credential stays the shown choice even when it is bound to another server (and so is not offered).
  const assigned = forge?.assigned?.id ? forge.assigned as Cred : null;
  const assignedElsewhere = !!assigned && !forge?.availableCredentials.some((c) => c.id === assigned.id);

  return (
    <div className="stack">
      {webUrl && <p><a className="link" href={webUrl} target="_blank" rel="noreferrer">{webUrl.replace(/^https?:\/\//, "")} <ExternalLink size={12} aria-label="opens in a new tab" /></a></p>}

      {devices.length === 0 ? (
        <div className="panel">
          <EmptyState title="No device has reported this repository yet."
            body={<>Run <code className="code">{"phd\u00a0link"}</code> in the project folder, then <code className="code">{"phd\u00a0git"}</code>.</>} />
        </div>
      ) : devices.map((d) => <Device key={d.deviceId} d={d} />)}

      <section className="panel" aria-labelledby="git-prs">
        <header className="panel-header">
          <h2 id="git-prs" className="section-title">Pull requests</h2>
          {forge?.tokenLabel && <span className="meta">Using {forge.tokenLabel}</span>}
        </header>
        <div className="stack">
          {pulls.data === undefined && <Spinner label="Loading pull requests" />}
          {forge?.hint && <p className="muted">{forge.hint}</p>}
          {pulls.data?.error && <p className="error-text">The forge did not answer: {pulls.data.error}</p>}
          {forge && (forge.availableCredentials.length > 0 || assigned) && (
            <div className="form-narrow">
              <Field label="Credential" hint={assignedElsewhere ? "The chosen credential is for another server than this repository's, so it is not used here. Choose one for this repository's server, or None." : repoShown && !forge.repoUrl ? `Choosing a credential also sets the project's repository to ${repoShown.replace(/^https?:\/\//, "")}.` : undefined}>
                <Dropdown value={assigned?.id ?? ""} onChange={(v) => void assign(v, repoShown)}
                  options={[
                    { value: "", label: "None" },
                    ...(assignedElsewhere && assigned ? [{ value: assigned.id, label: `${assigned.label} (${whereOf(assigned)}, not usable here)` }] : []),
                    ...forge.availableCredentials.map((c) => ({ value: c.id, label: `${c.label} (${whereOf(c)}${c.username ? `, ${c.username}` : ""})` })),
                  ]} />
              </Field>
              {/* A credential chosen before repositories were pinned: one click pins the repository shown. */}
              {assigned && !forge.repoUrl && repoShown && (
                <button type="button" className="btn btn-sm" onClick={() => void assign(assigned.id, repoShown)}>
                  Use it on {repoShown.replace(/^https?:\/\//, "")}
                </button>
              )}
            </div>
          )}
          {forge?.configured && prs.length === 0 && <p className="muted">No open pull requests.</p>}
          {prs.length > 0 && (
            <ul className="list">
              {prs.map((p) => (
                <li key={p.number} className="row">
                  <span className="row-main">
                    <a className="row-title link" href={p.url} target="_blank" rel="noreferrer">{p.title}</a>
                    <span className="row-meta">
                      <span className="ref">#{p.number}</span>
                      <span className="mono">{p.head} into {p.base}</span>
                      <span>{p.author}</span>
                      {p.draft && <span>Draft</span>}
                    </span>
                  </span>
                  {canAct && (
                    <span className="row-end">
                      <ConfirmButton className="btn btn-sm" disabled={busy} question={`Squash and merge #${p.number}?`} confirmLabel="Merge"
                        onConfirm={() => void act({ action: "pr-merge", number: p.number, method: "squash" }, `Merged #${p.number}.`)}>
                        <GitMerge size={14} aria-hidden /> Squash and merge
                      </ConfirmButton>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canAct && forge && (
            <form className="toolbar" onSubmit={(e) => { e.preventDefault(); void act({ action: "pr-create", title: newPr.title, base: newPr.base }, "Pull request opened."); }}>
              <input className="input grow" aria-label="Pull request title" placeholder={`Title, from ${forge.currentBranch ?? "the current branch"}`} value={newPr.title} onChange={(e) => setNewPr({ ...newPr, title: e.target.value })} />
              <input className="input w-short" aria-label="Base branch" value={newPr.base} onChange={(e) => setNewPr({ ...newPr, base: e.target.value })} />
              <button className="btn btn-primary" type="submit" disabled={busy || !newPr.title.trim() || !newPr.base.trim()}>Open pull request</button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
