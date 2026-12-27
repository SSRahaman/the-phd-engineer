"use client";
import { useState } from "react";
import { ExternalLink, GitMerge } from "lucide-react";
import type { GitRepoState } from "@/lib/deviceData";
import { compareDevice } from "@/lib/codeReport";
import { plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { ConfirmButton } from "./ConfirmButton";
import { GithubPopup, type GithubClient } from "./auth/GithubPopup";
import { Dropdown } from "./Dropdown";
import { toast } from "./Toaster";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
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
  after every turn), and this tab reads it when you come back to it. What stays here is the part of git that
  lives on the network: opening and merging pull requests.

  >>> One block per device, each with its age. The same project is checked out on several machines
  that genuinely differ; a single merged view would be wrong for all of them.
*/

interface DeviceGit { deviceId: string; deviceName: string | null; at: string; repo: GitRepoState }
/** `needsApp`: the computers reported a bench, and nobody has chosen its project app. */
interface GitAnswer { repo: { webUrl: string | null }; devices: DeviceGit[]; needsApp?: boolean }
interface Pr { number: number; title: string; state: string; author: string; url: string; head: string; base: string; draft?: boolean }
interface Cred { id: string; label: string; host: string; apiOrigin?: string | null; username: string | null; tokenTail: string }
/* Only an admin gets the vault (ids included) to choose from; anyone else sees the assigned credential's name and provider. */
interface Forge {
  githubClient?: GithubClient;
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
const PROVIDER: Record<string, string> = { github: "GitHub", gitlab: "GitLab" };
const bare = (u: string) => u.replace(/^https?:\/\//, "");
/** The provider, or the server's name for a credential bound to a self-hosted GitLab. */
const whereOf = (c: Cred) => (c.apiOrigin && !PUBLIC_API.includes(c.apiOrigin) ? c.apiOrigin.replace(/^https:\/\//, "") : c.host);

interface BranchCheck { hash: string; checkedAt: string; branch: string }

function Device({ d, projectId, app }: { d: DeviceGit; projectId: string; app?: string | null }) {
  const r = d.repo;
  const name = d.deviceName ?? "A device";
  const [check, setCheck] = useState<BranchCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = compareDevice(r, check?.hash);
  async function compare() {
    const params = new URLSearchParams({ device: d.deviceId, at: d.at });
    if (app) params.set("app", app);
    setBusy(true); setCheck(null); setError("");
    try {
      const res = await fetch("/api/projects/" + projectId + "/git/report?" + params, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok || !body.hash) setError(body.error ?? "GitHub could not confirm this branch.");
      else setCheck(body);
    } catch { setError("Could not reach GitHub. Try again."); }
    finally { setBusy(false); }
  }
  return (
    <section className="panel" aria-label={name}>
      <header className="panel-header">
        <h2 className="section-title">{name}</h2>
        <span className="meta">Reported <RelativeTime iso={d.at} /></span>
      </header>
      {!r.isRepo ? <p className="muted">This folder is not a git repository on that device.</p> : (
        <div className="stack">
          <div className="stack-sm">
            <div className="cluster">
              <StatusDot tone={state.tone} label={state.label} />
              {r.host === "github" && r.upstream && !r.detached && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void compare()}>{busy ? "Checking…" : "Check GitHub"}</button>}
            </div>
            {error && <p className="error-text" role="alert">{error}</p>}
            {check && <p className="meta" role="status">GitHub · {check.branch} · <code>{check.hash.slice(0, 8)}</code> · checked <RelativeTime iso={check.checkedAt} /></p>}
            <p className="hint">{check ? "Compared with the last device report." : "Based on the last device report and its local tracking branch."} Run <code className="code">phd git --fetch</code> on this device to refresh the report.</p>
          </div>
          <dl className="facts">
            <dt>Branch</dt>
            <dd>{r.detached ? "Detached HEAD" : <span className="mono">{r.branch ?? "Unknown"}</span>}{r.upstream && <span className="meta"> tracking {r.upstream}</span>}</dd>
            <dt>Working tree</dt>
            <dd>{r.dirty ? <StatusDot tone="warn" label={`${plural(r.changedCount, "file")} changed`} /> : r.statusKnown ? <StatusDot tone="ok" label="Clean" /> : "Unknown"}</dd>
            {state.counts && <>
              <dt>Device ahead</dt><dd>{plural(r.ahead, "commit")}</dd>
              <dt>Device behind</dt><dd>{plural(r.behind, "commit")}</dd>
            </>}
            {r.fetchedAt && <><dt>Last fetch</dt><dd><RelativeTime iso={r.fetchedAt} /></dd></>}
            {r.lastCommit && (
              <>
                <dt>Last commit</dt>
                <dd><span className="mono">{r.lastCommit.short}</span> {r.lastCommit.subject}<span className="meta"> by {r.lastCommit.author}{r.lastCommit.date && <>, <RelativeTime iso={r.lastCommit.date} /></>}</span></dd>
              </>
            )}
            {r.root && <><dt>Folder</dt><dd className="mono">{r.root}</dd></>}
          </dl>
          {state.counts && r.committedDiff && (
            <details>
              <summary className="link">Committed differences · {plural(r.committedDiff.count, "file")}</summary>
              <p className="hint">From the tracked branch to the device. A means added on the device, M means modified and D means absent on the device.</p>
              <ul className="list">
                {r.committedDiff.files.map((f, i) => <li key={i}><span className="code">{f.code}</span> {f.path}</li>)}
                {r.committedDiff.count > r.committedDiff.files.length && <li>Showing the first {r.committedDiff.files.length} files.</li>}
              </ul>
            </details>
          )}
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
  // A credential choice waiting for the admin to confirm the repository it will be used on.
  const [pin, setPin] = useState<{ id: string; label: string; repo: string } | null>(null);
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
    >>> RULE (round three: the tab reloads on every device report, so the repository shown could
    change under the admin's cursor): choosing a credential first asks "Use <credential> on
    <repository>?", with the repository taken at the moment of the choice, and Confirm sends exactly
    that one.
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
  const devices = git.data?.devices;
  const webUrl = git.data?.repo.webUrl ?? null;
  const forge = pulls.data?.forge ?? null;
  const prs = pulls.data?.prs ?? [];
  const canAct = !!forge?.configured && forge.canAct !== false;
  const repoShown = forge?.repoUrl || forge?.webUrl || webUrl;
  // The assigned credential stays the shown choice even when it is bound to another server (and so is not offered).
  const assigned = forge?.assigned?.id ? forge.assigned as Cred : null;
  const assignedElsewhere = !!assigned && !forge?.availableCredentials.some((c) => c.id === assigned.id);
  // Why the assigned credential is not used: another provider, or the same provider on another server.
  const provider = (h: string) => PROVIDER[h] ?? h;
  const elsewhereHint = !assigned ? undefined
    : !forge?.host ? `The chosen credential is for ${provider(assigned.host)}, and this repository is not on GitHub or GitLab, so it is not used here.`
    : assigned.host !== forge.host ? `The chosen credential is for ${provider(assigned.host)}, and this repository is on ${provider(forge.host)}, so it is not used here. Choose a credential for ${provider(forge.host)}, or None.`
    : "The chosen credential is for another server than this repository's, so it is not used here. Choose one for this repository's server, or None.";
  function choose(id: string) {
    if (!id || !repoShown) { setPin(null); void assign(id, repoShown); return; }
    const c = forge?.availableCredentials.find((x) => x.id === id) ?? (assigned?.id === id ? assigned : null);
    setPin({ id, label: c?.label ?? "this credential", repo: repoShown });
  }

  return (
    <div className="stack">
      {webUrl && <p><a className="link" href={webUrl} target="_blank" rel="noreferrer">{webUrl.replace(/^https?:\/\//, "")} <ExternalLink size={12} aria-label="opens in a new tab" /></a></p>}

      {git.failed && <LoadFailed what="The state of the repository" {...git.failed} />}
      {devices?.length === 0 ? (
        <div className="panel">
          {git.data?.needsApp
            ? <EmptyState title="This bench has no project app yet." body={<>Open <strong>Frappe</strong> above and choose <strong>Set as project app</strong>. Its repository is then shown here.</>} />
            : <EmptyState title="No device has reported this repository yet."
                body={<>Run <code className="code">{"phd\u00a0link"}</code> in the project folder, then <code className="code">{"phd\u00a0git"}</code>.</>} />}
        </div>
      ) : devices?.map((d) => <Device key={[d.deviceId, d.at, app, repoShown, assigned?.id].join(":")} d={d} projectId={projectId} app={app} />)}

      <section className="panel" aria-labelledby="git-prs">
        <header className="panel-header">
          <h2 id="git-prs" className="section-title">Pull requests</h2>
          {forge?.tokenLabel && <span className="meta">Using {forge.tokenLabel}{assigned?.username ? " · @" + assigned.username : ""}</span>}
        </header>
        <div className="stack">
          {pulls.data === undefined && <Spinner label="Loading pull requests" />}
          {pulls.failed && <LoadFailed what="The pull requests" line {...pulls.failed} />}
          {forge?.hint && <p className="muted">{forge.hint}</p>}
          {pulls.data?.error && <p className="error-text">The forge did not answer: {pulls.data.error}</p>}
          {forge?.githubClient && forge.webUrl && repoShown && !pin &&
            <div className="form-narrow">
              <GithubPopup key={repoShown} client={forge.githubClient} repo={forge.webUrl} onConnected={account => {
                setPin({ id: account.id, label: "@" + account.username, repo: repoShown });
                pulls.reload();
              }} />
            </div>}
          {forge && (forge.availableCredentials.length > 0 || assigned || pin) && (
            <div className="form-narrow">
              <Field label={forge.host === "github" ? "GitHub account" : "Credential"} hint={assignedElsewhere ? elsewhereHint : repoShown && !forge.repoUrl ? `Choosing a credential also sets the project's repository to ${bare(repoShown)}.` : undefined}>
                <Dropdown value={assigned?.id ?? ""} onChange={choose}
                  options={[
                    { value: "", label: "No assigned account" },
                    ...(assignedElsewhere && assigned ? [{ value: assigned.id, label: `${assigned.label} (${whereOf(assigned)}, not usable here)` }] : []),
                    ...forge.availableCredentials.map((c) => ({ value: c.id, label: `${c.label} (${whereOf(c)}${c.username ? `, ${c.username}` : ""})` })),
                  ]} />
              </Field>
              {/* A credential chosen before repositories were pinned: pins the repository shown, after the same confirmation. */}
              {assigned && !forge.repoUrl && repoShown && !pin && (
                <button type="button" className="btn btn-sm" onClick={() => setPin({ id: assigned.id, label: assigned.label, repo: repoShown })}>
                  Use it on {bare(repoShown)}
                </button>
              )}
              {pin && (
                <span className="cluster" role="group" aria-label="Confirm the repository" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setPin(null); } }}>
                  <span className="meta">Use “{pin.label}” on {bare(pin.repo)} for this project? This saves the repository and account together.</span>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => { const chosen = pin; setPin(null); void assign(chosen.id, chosen.repo); }}>Use it</button>
                  <button type="button" className="btn btn-sm" autoFocus onClick={() => setPin(null)}>Cancel</button>
                </span>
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
