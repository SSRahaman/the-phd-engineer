/**
 * The git state of a checkout — what `PUT /api/projects/{id}/git/snapshot` carries.
 * One `GitRepoState` for an ordinary project; one per app for a Frappe bench (the bench root is
 * not a repository, each folder under `apps/` is).
 *
 * >>> RULE: READ-ONLY, and LOCAL unless asked. Nothing here changes the working tree, the index
 * or a ref, and `git fetch` runs only when the caller passes `fetch: true` (`phd git --fetch`).
 * A hook fires many times an hour; if each one touched the network it would wake a VPN, prompt an
 * SSH agent, or hang on a captive portal. `behind` is therefore "as of the last fetch", and
 * `fetchedAt` (the age of FETCH_HEAD) tells the dashboard how old that is.
 *
 * >>> RESTRICTION (security): every call is `execFile` with an ARGUMENT ARRAY — never a shell
 * string — so a path or branch name cannot inject a command. `GIT_TERMINAL_PROMPT=0` and a
 * timeout make a call that wants a credential FAIL instead of waiting for a person who is not
 * there. `GIT_OPTIONAL_LOCKS=0` keeps `git status` from taking `index.lock` under the user's
 * (or Claude's) own git command running at the same moment.
 *
 * >>> RESTRICTION (credentials): the remote URL is passed through `sanitizeRemote()` before it
 * is returned — a token embedded in a remote never leaves this module.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describeRemote, sanitizeRemote } from "./remoteUrl.mjs";

const MAX_CHANGED = 200;   // the server's cap (src/lib/deviceData.ts); the total goes in changedCount
const MAX_LOG = 40;
const MAX_REPOS = 40;
const FORMAT = "%H%x1f%h%x1f%s%x1f%an%x1f%cI";

const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });

/** Run git; resolve with stdout, or null when it fails for any reason (not a repo, no upstream, no git). */
function git(cwd, args, { timeoutMs = 15_000, raw = false } = {}) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: timeoutMs, env: gitEnv(), maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) return resolve(null);
      const s = String(stdout);
      resolve(raw ? s : s.trim());
    });
  });
}

const toCommit = (line) => {
  if (!line) return null;
  const [hash, short, subject, author, date] = line.split("\x1f");
  return hash ? { hash, short, subject: subject ?? "", author: author ?? "", date: date ?? "" } : null;
};

/** The repository root containing `dir`, or null. */
export const repoRoot = (dir) => git(dir, ["rev-parse", "--show-toplevel"]);

/** `git status --porcelain=v1 -z` → [{ code, path }]. A rename/copy carries its old path as a second field. */
export function parsePorcelainZ(out) {
  const fields = String(out ?? "").split("\0");
  const changed = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.length < 4) continue;
    const xy = f.slice(0, 2);
    changed.push({ code: xy.trim() || "?", path: f.slice(3) });
    if (xy[0] === "R" || xy[0] === "C") i++;   // skip the "from" path
  }
  return changed;
}

/**
 * The raw URL of the remote this checkout talks to: the current branch's tracking remote, else
 * `origin`, else `upstream`, else the first one. >>> RAW — it may hold a credential; callers
 * outside this module get it through `remoteOf()` / `repoState()`, which sanitise it.
 */
async function rawRemote(root, branch) {
  const names = (await git(root, ["remote"]))?.split("\n").map((s) => s.trim()).filter(Boolean) ?? [];
  if (!names.length) return { name: null, url: null };
  const tracking = branch ? await git(root, ["config", "--get", `branch.${branch}.remote`]) : null;
  const name = [tracking, "origin", "upstream"].find((n) => n && names.includes(n)) ?? names[0];
  return { name, url: await git(root, ["config", "--get", `remote.${name}.url`]) };
}

/** The sanitised remote URL of the repository containing `dir` (null: not a repo, no remote, or a local path). */
export async function remoteOf(dir) {
  const root = await repoRoot(dir);
  if (!root) return null;
  const branch = await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return sanitizeRemote((await rawRemote(root, branch)).url);
}

const notARepo = (dir, app) => ({
  app, root: dir, isRepo: false, branch: null, detached: false, upstream: null, remoteUrl: null, host: null, webUrl: null,
  ahead: 0, behind: 0, fetchedAt: null, dirty: false, changed: [], changedCount: 0, lastCommit: null, log: [],
});

/**
 * @param {string} dir
 * @param {{ app?: string | null, fetch?: boolean }} [opts]
 * @returns {Promise<object>} a GitRepoState (+ `remoteUrl`, which the server reduces to host + webUrl;
 *          + `fetchError` when `fetch` was asked for and failed)
 */
export async function repoState(dir, { app = null, fetch = false } = {}) {
  const root = await repoRoot(dir);
  if (!root) return notARepo(dir, app);

  // `symbolic-ref` names the branch even before its first commit; it fails only on a detached HEAD.
  const branch = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])) || null;
  const remote = await rawRemote(root, branch);

  let fetchError = null, fetchedNow = false;
  if (fetch) {
    if (!remote.name) fetchError = "no remote to fetch from";
    else if ((await git(root, ["fetch", "--quiet", "--prune", remote.name], { timeoutMs: 60_000 })) === null) fetchError = `git fetch ${remote.name} failed (no network, or it needs a credential)`;
    else fetchedNow = true;
  }

  const upstream = branch ? await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]) : null;
  let ahead = 0, behind = 0;
  if (upstream) {
    const lr = await git(root, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);   // "<behind>\t<ahead>"
    if (lr) { const [b, a] = lr.split(/\s+/).map(Number); behind = b || 0; ahead = a || 0; }
  }

  // raw: a leading space is part of the two-column status
  const all = parsePorcelainZ(await git(root, ["status", "--porcelain=v1", "-z"], { raw: true }));
  const log = ((await git(root, ["log", "-n", String(MAX_LOG), `--format=${FORMAT}`])) ?? "").split("\n").map(toCommit).filter(Boolean);

  let fetchedAt = null;
  if (fetchedNow) fetchedAt = new Date().toISOString();
  else {
    const gitDir = await git(root, ["rev-parse", "--absolute-git-dir"]);
    try { if (gitDir) fetchedAt = statSync(path.join(gitDir, "FETCH_HEAD")).mtime.toISOString(); } catch { /* never fetched */ }
  }

  const remoteUrl = sanitizeRemote(remote.url);
  return {
    app, root, isRepo: true,
    branch, detached: !branch,
    upstream: upstream || null,
    remoteUrl, ...describeRemote(remoteUrl),
    ahead, behind, fetchedAt,
    dirty: all.length > 0, changed: all.slice(0, MAX_CHANGED), changedCount: all.length,
    lastCommit: log[0] ?? null, log,
    ...(fetchError ? { fetchError } : {}),
  };
}

/**
 * Every repository of a project.
 * @param {{ root: string, bench?: string | null, frappeApp?: string | null, fetch?: boolean }} where
 *   `bench` set → one entry per app under `<bench>/apps` that is a git repo (the project's own app first);
 *   otherwise the single repository at `root`.
 */
export async function projectRepos({ root, bench = null, frappeApp = null, fetch = false }) {
  if (!bench) return [await repoState(root, { fetch })];
  let names = [];
  try {
    names = readdirSync(path.join(bench, "apps"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith(".") && existsSync(path.join(bench, "apps", d.name, ".git")))
      .map((d) => d.name).sort();
  } catch { /* no apps/ */ }
  if (frappeApp && names.includes(frappeApp)) names = [frappeApp, ...names.filter((n) => n !== frappeApp)];
  names = names.slice(0, MAX_REPOS);
  const out = new Array(names.length);
  let next = 0;
  // a few at a time: a bench has a dozen apps and each state is ~8 short git calls
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
    for (let i = next++; i < names.length; i = next++) out[i] = await repoState(path.join(bench, "apps", names[i]), { app: names[i], fetch });
  }));
  return out;
}
