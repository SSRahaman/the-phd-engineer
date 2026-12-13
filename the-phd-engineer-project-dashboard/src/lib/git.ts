import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Read-and-act on a project's local git repo — the Pass-11 tracer bullet: scan
 * state, fetch to compare against the remote, and (gated) pull/push.
 *
 * >>> RESTRICTION (security): every git call goes through `git()` which uses
 * execFile with an ARGUMENT ARRAY — never a shell string — so a repo path or
 * branch name can't inject a command. And `GIT_TERMINAL_PROMPT=0` + a timeout
 * mean a call that needs a credential (a private fetch/push with no ambient auth)
 * FAILS FAST instead of hanging the request forever (Pragmatic §22).
 *
 * >>> WHY no token storage: push/pull rely on the USER's ambient git auth (SSH
 * keys / credential helper). The dashboard never stores a git credential. That
 * keeps the safe local slice shippable now; authenticated PR/merge/clone (which
 * need a token) are a later sub-pass.
 */

export interface GitCommit { hash: string; short: string; subject: string; author: string; date: string }
export interface GitStatus {
  isRepo: boolean;
  root?: string;
  branch?: string;
  detached?: boolean;
  remoteUrl?: string | null;
  host?: "github" | "gitlab" | "bitbucket" | "other" | null;
  webUrl?: string | null;
  upstream?: string | null;
  ahead?: number;   // local commits not on the remote-tracking branch (to push)
  behind?: number;  // remote commits not local (to pull) — the "update available" signal
  dirty?: boolean;
  changed?: { code: string; path: string }[];
  lastCommit?: GitCommit | null;
  fetched?: boolean;      // did we just fetch the remote?
  fetchError?: string | null;
  error?: string;
}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never" };
// `raw` keeps stdout verbatim — porcelain lines lead with a 2-col status where a
// leading space is significant, so trimming would shift the first line's path.
async function git(cwd: string, args: string[], timeout = 15000, raw = false): Promise<string> {
  const { stdout } = await run("git", args, { cwd, timeout, env: ENV, maxBuffer: 4 * 1024 * 1024 });
  const s = stdout.toString();
  return raw ? s : s.trim();
}
/** Never-throws variant — returns null when the command fails (e.g. no upstream). */
async function tryGit(cwd: string, args: string[], timeout = 15000, raw = false): Promise<string | null> {
  try { return await git(cwd, args, timeout, raw); } catch { return null; }
}

/** git@host:org/repo.git | https://host/org/repo(.git) → a browsable https URL + host. */
function parseRemote(url: string | null): { host: GitStatus["host"]; webUrl: string | null } {
  if (!url) return { host: null, webUrl: null };
  let host: string | null = null, path: string | null = null;
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?$/.exec(url);
  const https = /^https?:\/\/(?:[^@]+@)?([^/]+)\/(.+?)(?:\.git)?$/.exec(url);
  if (ssh) { host = ssh[1]; path = ssh[2]; }
  else if (https) { host = https[1]; path = https[2]; }
  if (!host || !path) return { host: "other", webUrl: null };
  const kind = /github\./.test(host) ? "github" : /gitlab\./.test(host) ? "gitlab" : /bitbucket\./.test(host) ? "bitbucket" : "other";
  return { host: kind, webUrl: `https://${host}/${path}` };
}

/** Normalise a user-entered repo URL (git@… or https://…) → { host, webUrl }. */
export function normalizeRepoUrl(url: string | null | undefined): { host: GitStatus["host"]; webUrl: string | null } {
  return parseRemote(url ?? null);
}

const toCommit = (raw: string | null): GitCommit | null => {
  if (!raw) return null;
  const [hash, short, subject, author, date] = raw.split("\x1f");
  return hash ? { hash, short, subject, author, date } : null;
};

/**
 * Scan a project's repo. Local-only by default (instant); pass `{ fetch: true }`
 * to update remote-tracking refs first so `behind` reflects the real remote.
 */
export async function gitStatus(rootPath: string | null, opts?: { fetch?: boolean }): Promise<GitStatus> {
  if (!rootPath) return { isRepo: false, error: "No root path set for this project." };
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { isRepo: false, error: "Not a git repository (or git is unavailable)." };

  let fetched = false, fetchError: string | null = null;
  if (opts?.fetch) {
    try { await git(root, ["fetch", "--quiet", "--prune"], 30000); fetched = true; }
    catch (e) { fetchError = (e as Error).message.split("\n")[0] || "fetch failed"; }
  }

  const branchRaw = await tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const detached = branchRaw === "HEAD" || branchRaw === null;
  const remoteUrl = await tryGit(root, ["remote", "get-url", "origin"]);
  const upstream = await tryGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);

  let ahead: number | undefined, behind: number | undefined;
  if (upstream) {
    // left-right count: "<behind>\t<ahead>" for @{u}...HEAD
    const lr = await tryGit(root, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
    if (lr) { const [b, a] = lr.split(/\s+/).map(Number); behind = b; ahead = a; }
  }

  const porcelain = await tryGit(root, ["status", "--porcelain"], 15000, true); // raw: leading space is part of the status
  const changed = (porcelain || "").split("\n").filter(Boolean).map((l) => ({ code: l.slice(0, 2).trim(), path: l.slice(3) }));
  const lastCommit = toCommit(await tryGit(root, ["log", "-1", "--pretty=format:%H\x1f%h\x1f%s\x1f%an\x1f%cI"]));
  const { host, webUrl } = parseRemote(remoteUrl);

  return {
    isRepo: true, root, branch: detached ? undefined : branchRaw!, detached,
    remoteUrl: remoteUrl ?? null, host, webUrl, upstream: upstream ?? null,
    ahead, behind, dirty: changed.length > 0, changed: changed.slice(0, 100),
    lastCommit, fetched, fetchError,
  };
}

/** Pull, fast-forward ONLY — refuses to auto-merge/rebase (no surprise conflicts). */
export async function gitPull(rootPath: string): Promise<{ ok: boolean; output: string }> {
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, output: "Not a git repository." };
  // >>> WHY these pre-checks: a fresh Frappe app repo (git now runs in <bench>/apps/<app>) is
  // often on a branch with NO upstream, and a raw `git pull` then emits a cryptic
  // "fatal: no upstream configured for branch". Translate the common "nothing to pull yet"
  // states into plain, actionable guidance before attempting the pull.
  const branch = await tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === "HEAD") return { ok: false, output: "This repo is on a detached HEAD (not on a branch), so there's nothing to pull. Check out a branch first." };
  const upstream = await tryGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) {
    const remotes = await tryGit(root, ["remote"]);
    if (!remotes) return { ok: false, output: "No remote is set for this repo, so there's nothing to pull. Add one first (e.g. git remote add origin <url>)." };
    return { ok: false, output: `The branch "${branch}" isn't tracking a remote branch yet, so there's nothing to pull. Set its upstream first — e.g. git branch --set-upstream-to=origin/${branch}, or git push -u origin ${branch}.` };
  }
  try { return { ok: true, output: await git(root, ["pull", "--ff-only"], 30000) }; }
  catch (e) { return { ok: false, output: (e as { stderr?: string; message: string }).stderr || (e as Error).message }; }
}

/** Push the current branch (relies on the user's ambient auth; fails fast otherwise). */
export async function gitPush(rootPath: string): Promise<{ ok: boolean; output: string }> {
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, output: "Not a git repository." };
  try { return { ok: true, output: await git(root, ["push"], 30000) }; }
  catch (e) { return { ok: false, output: (e as { stderr?: string; message: string }).stderr || (e as Error).message }; }
}

/**
 * Push the current branch to an explicit repo URL using a forge TOKEN (the
 * project's assigned credential). The token is injected into a one-shot push URL
 * — NOT saved as a remote — so an unconfigured local git still pushes.
 *
 * >>> RESTRICTION: the token rides in the push URL (argv for the push's lifetime,
 * a minor local-only exposure) and is SCRUBBED from any error output here so it
 * never surfaces in a toast/log. host picks the auth user (GitHub x-access-token,
 * GitLab oauth2).
 */
export async function gitPushToUrl(rootPath: string, repoUrl: string, token: string): Promise<{ ok: boolean; output: string }> {
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, output: "Not a git repository." };
  const { host, webUrl } = parseRemote(repoUrl);
  if (!webUrl) return { ok: false, output: "Couldn't parse the repository URL." };
  const branch = await tryGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch || branch === "HEAD") return { ok: false, output: "Detached HEAD — checkout a branch before pushing." };
  const user = host === "gitlab" ? "oauth2" : "x-access-token";
  const authUrl = webUrl.replace(/^https:\/\//, `https://${user}:${encodeURIComponent(token)}@`) + ".git";
  const scrub = (s: string) => s.split(encodeURIComponent(token)).join("***").split(token).join("***");
  try {
    const out = await git(root, ["push", authUrl, `${branch}:${branch}`], 45000);
    return { ok: true, output: scrub(out) || `Pushed ${branch} → ${webUrl}.` };
  } catch (e) {
    return { ok: false, output: scrub((e as { stderr?: string; message: string }).stderr || (e as Error).message) };
  }
}

// ── Version travel (local, no auth) ─────────────────────────────────────────

/** Commit history for the history / version-travel view. */
/**
 * Stage everything and commit — the "add · commit" half of the local loop.
 * >>> RESTRICTION: the message is passed as an ARGV element (never a shell string), and an
 * empty tree is reported rather than committed, so this can't create empty commits by accident.
 * It deliberately does NOT push: sending work to a remote stays a separate, explicit action.
 */
export async function gitCommitAll(rootPath: string, message: string): Promise<{ ok: boolean; output: string }> {
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, output: "Not a git repository." };
  const dirty = await tryGit(root, ["status", "--porcelain"], 15000, true);
  if (!dirty || !dirty.trim()) return { ok: false, output: "Nothing to commit — the working tree is clean." };
  try {
    await git(root, ["add", "-A"], 30000);
    const out = await git(root, ["commit", "-m", message], 30000);
    return { ok: true, output: out };
  } catch (e) {
    return { ok: false, output: (e as { stderr?: string; message: string }).stderr || (e as Error).message };
  }
}

export async function gitLog(rootPath: string | null, limit = 40): Promise<GitCommit[]> {
  const root = rootPath ? await tryGit(rootPath, ["rev-parse", "--show-toplevel"]) : null;
  if (!root) return [];
  const raw = await tryGit(root, ["log", `-${Math.min(Math.max(limit, 1), 200)}`, "--pretty=format:%H\x1f%h\x1f%s\x1f%an\x1f%cI"], 20000, true);
  return (raw || "").split("\n").map(toCommit).filter((c): c is GitCommit => c !== null);
}

/**
 * A git ref is safe to hand to `git checkout` iff it can't be read as an option.
 * >>> RESTRICTION: execFile already blocks shell injection, but a ref beginning
 * with "-" would be parsed as a FLAG (option injection). Reject that and any
 * character outside the ref grammar. (Pragmatic §21 — enforce the precondition.)
 */
export const isSafeRef = (ref: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._/\-^~@{}]*$/.test(ref) && !ref.includes("..") && ref.length <= 200;

/** Travel to a commit / tag / branch (mutates the working tree — gate + confirm). */
export async function gitCheckout(rootPath: string, ref: string): Promise<{ ok: boolean; output: string; status: GitStatus }> {
  const root = await tryGit(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!root) return { ok: false, output: "Not a git repository.", status: { isRepo: false } };
  if (!isSafeRef(ref)) return { ok: false, output: "Refusing an unsafe ref.", status: await gitStatus(rootPath) };
  try {
    const out = await git(root, ["checkout", ref], 20000);
    return { ok: true, output: out || `Now at ${ref}.`, status: await gitStatus(rootPath) };
  } catch (e) {
    return { ok: false, output: (e as { stderr?: string; message: string }).stderr || (e as Error).message, status: await gitStatus(rootPath) };
  }
}
