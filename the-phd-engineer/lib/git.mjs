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
 *
 * >>> RESTRICTION (a .git/config the person did not write): the Stop hook runs git in every linked
 * folder, on its own, many times an hour — and a folder can come from a downloaded archive whose
 * `.git/config` (or a file it includes) was written by someone else. Several settings there make
 * even a "read-only" git command RUN A PROGRAM: `core.fsmonitor` (on `status`), a filter driver's
 * `clean` / `process` (on `status`, for a file whose index entry looks stale), `core.hooksPath`
 * (the reference-transaction hook, on `fetch`), `log.showSignature` + `gpg.program` (on `log`),
 * `remote.<name>.uploadpack` (on a local `fetch`), `core.gitProxy` / an `ext::` URL (on `fetch`).
 * So every call here:
 *   · passes `SAFE_CONFIG` on the command line (it overrides every config file): no fsmonitor, hooks
 *     looked up in the null device, no signature checks, `ext::` never, `file://` only as asked, and
 *     no automatic gc / maintenance (a fetch starts it, and gc runs `gc.recentObjectsHook`);
 *   · runs with GIT_PROXY_COMMAND set (empty unless the person set one), which makes git ignore
 *     `core.gitProxy` from config;
 * and `repoState` first reads which of those settings come from the REPOSITORY's own config
 * (`git config --local`, and `--worktree` when the repository turns that file on; includes
 * followed) and overrides each one (`repoGuard`): its filter drivers get empty commands (git then
 * stores the file as it is), and `fetch` is told `--upload-pack=git-upload-pack` (for that key the
 * FIRST value git reads wins, so `-c` cannot override it). The person's own filters (global /
 * system, e.g. git-lfs) keep working. `git status` does not descend into submodules
 * (`--ignore-submodules=dirty`), whose config was not checked, and `fetch` does not recurse into
 * them. A repository config that sets its own ssh command, credential helper, proxy command,
 * alternate-refs command or gc hook — or an HTTP proxy or TLS trust setting, which would let someone
 * else read the credential YOUR helper sends to the real host, or an HTTP cookie file, which a fetch
 * with `http.saveCookies` overwrites — is not fetched for at all (`fetchError` says why): those
 * settings have legitimate uses, but phd cannot tell a planted one from yours.
 * >>> FAIL CLOSED: when the repository's config cannot be read for that check (git fails or times
 * out, an option it does not know, a config too large to read back), nothing that config could
 * make run is run: `status` is skipped and `fetch` is refused. The check uses only `--local` /
 * `--worktree` (every git since 2.20), never `--show-scope` (2.26+): on an older git that fallback
 * once read the person's GLOBAL credential helper as the repository's.
 */
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { appsAmong } from "./index/frappe.mjs";
import { printable } from "./log.mjs";
import { describeRemote, sanitizeRemote } from "./remoteUrl.mjs";

const MAX_CHANGED = 200;   // the server's cap (src/lib/deviceData.ts); the total goes in changedCount
const MAX_LOG = 40;
const MAX_REPOS = 40;
// NUL between the fields, and (with `log -z`) after each commit: git cannot put a NUL in a subject or
// a name, so a planted \x1f or newline in a commit message cannot shift the fields that follow it
const FORMAT = "%H%x00%h%x00%s%x00%an%x00%cI";
const FIELDS = 5;
const HEX = /^[0-9a-f]{4,64}$/;
const ISO_DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/;

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";
/** On every call, before the subcommand. Command-line config wins over every config file. */
export const SAFE_CONFIG = [
  "--no-pager",
  "-c", "core.fsmonitor=false",
  "-c", `core.hooksPath=${NULL_DEVICE}`,
  "-c", "protocol.file.allow=user",
  "-c", "protocol.ext.allow=never",
  "-c", "log.showSignature=false",
  "-c", "fetch.recurseSubmodules=false",
  // >>> no automatic housekeeping: `fetch` would start `gc --auto` / `maintenance run --auto`, and
  // gc runs a repository's own `gc.recentObjectsHook` through the shell (git 2.42+)
  "-c", "gc.auto=0",
  "-c", "maintenance.auto=false",
];

export const gitEnv = () => ({
  ...process.env,
  // GIT_TERMINAL_PROMPT=0 + no askpass: a call that wants a credential fails instead of waiting for a person
  GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C",
  // set (even empty), it makes git ignore core.gitProxy from any config file
  GIT_PROXY_COMMAND: process.env.GIT_PROXY_COMMAND ?? "",
});

/** With one of these set, as inside a Git hook, Git speaks of ANOTHER repository than the one of the folder. */
const ELSEWHERE = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"];
/** `gitEnv()` for a call that must not leave the folder it runs in. */
export const gitEnvHere = () => Object.fromEntries(Object.entries(gitEnv()).filter(([k]) => !ELSEWHERE.includes(k)));

/**
 * Run git; resolve with stdout, or null when it fails for any reason (not a repo, no upstream, no git).
 * `emptyOn`: exit codes that mean "nothing found" rather than failure (`git config --get-regexp` exits 1).
 */
function git(cwd, args, { timeoutMs = 15_000, raw = false, guard = [], emptyOn = [], input = null } = {}) {
  return new Promise((resolve) => {
    const child = execFile("git", [...SAFE_CONFIG, ...guard, ...args], { cwd, timeout: timeoutMs, env: gitEnv(), maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) return resolve(emptyOn.includes(error.code) ? "" : null);
      const s = String(stdout);
      resolve(raw ? s : s.trim());
    });
    if (input === null) return;
    child.stdin?.on("error", () => {});      // git ended first; its exit code says why
    child.stdin?.end(input);
  });
}

/**
 * `git log -z --format=FORMAT` → [{ hash, short, subject, author, date }].
 * >>> a commit message and its author name are written by whoever made the commit: no terminal
 * escape or bidi control from them is printed by `phd git` or shown on the dashboard (`printable`),
 * the hashes must be hex and the date an ISO date (else ""), and parsing stops at the first record
 * that does not look like one — a field is never shown in another field's place.
 */
export function parseLog(out) {
  const f = String(out ?? "").split("\0");
  const commits = [];
  for (let i = 0; i + FIELDS <= f.length; i += FIELDS) {
    const [hash, short, subject, author, date] = f.slice(i, i + FIELDS);
    if (!HEX.test(hash) || !HEX.test(short)) break;
    commits.push({ hash, short, subject: printable(subject), author: printable(author), date: ISO_DATE.test(date) ? date : "" });
  }
  return commits;
}

/**
 * The repository root containing `dir`, or null.
 * >>> A `.git/config` can move the work tree (`core.worktree`) to a parent folder — the home
 * folder, say — and `status` would then list every file name in it. A root with no `.git` of its
 * own (folder or file) is not taken.
 */
export async function repoRoot(dir) {
  const top = (await git(dir, ["rev-parse", "--show-toplevel"], { raw: true }))?.replace(/\r?\n$/, "");      // not trimmed: the name of a folder can end with a space
  if (!top) return null;
  if (existsSync(path.join(top, ".git"))) return top;
  let real = top;
  try { real = realpathSync(top); } catch { /* keep top */ }
  return existsSync(path.join(real, ".git")) ? top : null;
}

/**
 * Repository config keys that run a program, whatever command reads them — or that would show the
 * person's credential (sent by their own helper for the real host) to someone else on `fetch`.
 */
const GUARDED = /^(filter\..+\.(clean|smudge|process)|remote\..+\.(uploadpack|receivepack|proxy)|core\.(sshcommand|gitproxy|alternaterefscommand)|credential\..*helper|http\.(.+\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve|cookiefile|savecookies)|(gc|pack)\.(.+\.)?recentobjectshook)$/i;
/**
 * Read only by `fetch` (or by the housekeeping a fetch could start), and legitimate in a repository's
 * own config — so a fetch is refused, not altered. >>> `http.cookieFile` + `http.saveCookies` make
 * the fetch WRITE a cookie jar over any file the person can write (and `-c http.saveCookies=false`
 * cannot undo it: a URL-specific `http.<url>.saveCookies` wins over the plain key).
 * `gc.recentObjectsHook` (`pack.` on git 2.41) is a shell command; SAFE_CONFIG already keeps gc from
 * running, and a fetch is refused as well, so no later change there can bring it back.
 */
const NO_FETCH = /^(core\.(sshcommand|gitproxy|alternaterefscommand)|credential\..*helper|remote\..+\.proxy|http\.(.+\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve|cookiefile|savecookies)|(gc|pack)\.(.+\.)?recentobjectshook)$/i;
/** The same keys for `git config --get-regexp` (it lower-cases section and key), plus the switch that turns on `config.worktree`. */
const GUARD_RE = "^(filter\\..*\\.(clean|smudge|process)|remote\\..*\\.(uploadpack|receivepack|proxy)|core\\.(sshcommand|gitproxy|alternaterefscommand)|credential\\..*helper|http\\.(.*\\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve|cookiefile|savecookies)|(gc|pack)\\.(.*\\.)?recentobjectshook|extensions\\.worktreeconfig)$";
const SAFE_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * What the repository's OWN config sets that would run a program, and how to neutralise it.
 * → `{ args, fetchArgs, ok, noFetch, unread }`: `args` are `-c` overrides for every call,
 * `fetchArgs` options for `git fetch`; `ok` false means a filter driver could not be overridden
 * safely (an odd name) — then `status` is not run at all; `noFetch` names settings that make phd
 * refuse to fetch; `unread` means the config could not be read for this check (see FAIL CLOSED).
 */
export async function repoGuard(root) {
  // `--local` is the repository's own .git/config (and what it includes), never the person's global
  // or system file; exit 1 is "no such key". Anything else — null — is a failure, and fails closed.
  const read = (scope) => git(root, ["config", scope, "--includes", "-z", "--get-regexp", GUARD_RE], { raw: true, emptyOn: [1] });
  const local = await read("--local");
  // >>> git reads `config.worktree` only when extensions.worktreeConfig is TRUE in the repository's
  // own config file — not through an include, and not when it is false. Ask git for that value the
  // way git reads it (`--local` without `--includes`, as a boolean): `--worktree` fails (exit 128)
  // in a repository with a linked worktree whose extension is false, and that is not "unreadable".
  let worktree = "";
  if (local !== null && /(^|\0)extensions\.worktreeconfig(\n|\0|$)/i.test(local)) {
    const on = await git(root, ["config", "--local", "--bool", "--get", "extensions.worktreeConfig"], { emptyOn: [1] });
    worktree = on === null ? null : on === "true" ? await read("--worktree") : "";
  }
  if (local === null || worktree === null) return { args: [], fetchArgs: [], ok: false, noFetch: [], unread: true };
  const args = [], fetchArgs = [], noFetch = new Set();
  let ok = true;
  for (const field of `${local}\0${worktree}`.split("\0")) {
    const key = field.split("\n")[0];
    if (!key || !GUARDED.test(key)) continue;
    if (NO_FETCH.test(key)) { noFetch.add(printable(key.toLowerCase()).slice(0, 120)); continue; }
    if (/^remote\./i.test(key)) {
      // receive-pack runs only on push, which phd never does
      if (/\.uploadpack$/i.test(key) && !fetchArgs.length) fetchArgs.push("--upload-pack=git-upload-pack");
      continue;
    }
    const m = /^filter\.(.+)\.[a-z]+$/i.exec(key);
    if (!m || !SAFE_NAME.test(m[1])) { ok = false; continue; }
    args.push("-c", `filter.${m[1]}.clean=`, "-c", `filter.${m[1]}.smudge=`, "-c", `filter.${m[1]}.process=`);
  }
  return { args, fetchArgs, ok, noFetch: [...noFetch], unread: false };
}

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

/** The Git folder that all working copies of one repository share (`git worktree`). Null: Git does not open the repository. */
export async function commonGitDir(root) {
  const dir = await git(root, ["rev-parse", "--git-common-dir"]);
  try { return dir ? realpathSync(path.resolve(root, dir)) : null; } catch { return null; }
}

/** Is `dir` a second working copy (`git worktree`) of the repository whose own folder is `own`? */
export async function isWorktreeOf(dir, own) {
  const shared = await commonGitDir(own), at = path.join(own, ".git");
  try {
    // a submodule has a file here, and its Git folder is in the repository around it
    const mine = realpathSync(statSync(at).isDirectory() ? at : await git(own, ["rev-parse", "--absolute-git-dir"]));
    return shared === mine && shared === await commonGitDir(dir) && realpathSync(dir) !== realpathSync(own);
  } catch { return false; }
}

/**
 * The repository's own folder, when `dir` lies in a second working copy (`git worktree`) of it. Null in that folder itself, and where a
 * repository has none, as a bare one. In every folder but a worktree or a submodule it asks Git nothing: a hook waits for the answer.
 */
export async function ownFolder(dir) {
  let top = path.resolve(dir);
  while (!existsSync(path.join(top, ".git"))) { if (path.dirname(top) === top) return null; top = path.dirname(top); }
  if (statSync(path.join(top, ".git")).isDirectory()) return null;
  const shared = await commonGitDir(top);
  if (!shared) return null;
  const way = path.basename(shared) === ".git" ? ".." : await git(shared, ["config", "--file", "config", "--get", "core.worktree"]);      // the second is a submodule's
  const own = way && path.resolve(shared, way);
  return own && await isWorktreeOf(top, own) ? own : null;
}

/**
 * Is there a repository in this very folder, whether Git opens it or not? Git refuses one that belongs to another user of this computer, as
 * often in Docker, and one with a broken file.
 * >>> RULE: ask this before a person is told to make a repository, or phd makes one.
 * A `git init` that was cut off has not all of these, and the next one repairs it.
 */
export function holdsRepository(dir) {
  const at = path.join(dir, ".git");
  try { return !statSync(at).isDirectory() || ["HEAD", "objects", "refs"].every((name) => existsSync(path.join(at, name))); } catch { return false; }
}

/** Git found no repository for `dir`. Is one there, or around it, that Git does not open (`holdsRepository`)? */
export function closedRepository(dir) {
  for (let cur = dir; ; cur = path.dirname(cur)) {
    if (holdsRepository(cur)) return true;
    if (path.dirname(cur) === cur) return false;
  }
}

/**
 * A name as Git compares it. "é" and the Bengali "ো" can be one sign or two. The Finder of a Mac stores two, and Git there reads every
 * name as one (`core.precomposeUnicode`), except a name it gets through a pipe.
 */
export const asGitReads = (name) => (process.platform === "darwin" ? name.normalize("NFC") : name);
const among = (paths, found) => { const names = new Set(found.map((p) => p.normalize("NFC"))); return paths.filter((p) => names.has(p.normalize("NFC"))); };

/** What the repository at `root` holds at or below these paths. `mode`: only entries of this kind. */
export async function trackedBelow(root, paths, mode = "") {
  if (!paths.length) return [];
  const out = await git(root, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...paths], { raw: true });
  return (out ?? "").split("\0").filter((line) => line && line.startsWith(mode)).map((line) => line.slice(line.indexOf("\t") + 1));
}
/** Of these folders below `root`, the ones its repository keeps as a commit of another repository: its submodules. */
export const submodulesAmong = async (root, folders) => among(folders, await trackedBelow(root, folders, "160000 "));

/** Of these paths below `root`, the ones a `.gitignore` leaves out, also when they are in the repository already. Null: Git does not say. */
export async function leftOutAmong(root, paths) {
  if (!paths.length) return [];
  // "./" in front: a name can begin with ":", which means something else to Git
  const out = await git(root, ["check-ignore", "--no-index", "--stdin", "-z"], { raw: true, emptyOn: [1], input: paths.map((p) => `./${asGitReads(p)}\0`).join("") });
  return out === null ? null : among(paths, out.split("\0").map((p) => p.slice(2)));
}

/** What Git said about other branches in these 5 seconds, and what is left of its one second (`onBranches`). */
const moment = { began: 0, left: 0, said: new Map() };

/**
 * For a folder that has the file `name` not: the branches of its repository that have it, `[{ branch, text, usual }]`, the newest first. `usual`: the
 * one that the others are made from. Empty: none has it, or it was taken out: in this folder, by a commit of this branch, or by one of the usual branch.
 * Null: Git does not say.
 *
 * >>> RULE (#card1798): all folders that are asked about within 5 seconds share one second, and an answer counts for these 5 seconds. A hook asks
 * about the same folder several times before its request, and Git on a disk in the network can need longer than the whole hook has.
 * >>> WHY it waits, unlike the other calls here: the link of a folder is looked up in the middle of everything (`findLink` in lib/project.mjs).
 */
export function onBranches(root, name) {
  const now = Date.now(), file = path.join(root, name);
  if (now - moment.began > 5000) Object.assign(moment, { began: now, left: 1000, said: new Map() });
  if (!moment.said.has(file)) {
    moment.said.set(file, askBranches(root, name, now + moment.left));
    moment.left -= Date.now() - now;
  }
  return moment.said.get(file);
}

function askBranches(root, name, until) {
  // >>> RESTRICTION: only what lies in this folder. Where its `.git` is broken, Git would answer for the repository around it. And from a clone
  // without all of its files (`--filter`) it would fetch them, with the programs that this repository's own config names.
  const env = { ...gitEnvHere(), GIT_CEILING_DIRECTORIES: path.dirname(root), GIT_ALLOW_PROTOCOL: "none" };
  const ask = (args, input) => {
    const timeout = until - Date.now();
    const r = timeout > 0 && spawnSync("git", [...SAFE_CONFIG, ...args], { cwd: root, env, input, timeout, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    return r && r.status === 0 ? r.stdout : null;
  };
  const list = ask(["for-each-ref", "--sort=-committerdate", "--format=%(refname) %(symref)", "refs/heads", "refs/remotes"]);
  if (!list) return null;
  const refs = list.toString().split("\n").filter(Boolean).map((line) => line.split(" ")), tips = refs.filter(([, to]) => !to).map(([ref]) => ref);
  // `origin/HEAD` names the branch that a clone began with
  const first = refs.flatMap(([, to]) => (to ? [to, to.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/")] : [])), usual = first.length ? first : ["refs/heads/main", "refs/heads/master"];
  const out = ask(["cat-file", "--batch"], ["HEAD", ...tips].map((at) => `${at}:${name}\n`).join(""));
  if (!out) return null;
  const [here, ...there] = texts(out), ends = tips.map((ref, i) => ({ ref, text: there[i] ?? null })), have = here === null ? ends.filter((b) => b.text !== null) : [];
  if (!have.length) return [];
  // >>> WHY the usual branch as well: who takes a link out does it there, for everybody. One forgotten branch that still has the file brought it back in each older one
  const without = ends.filter((b) => b.text === null && usual.includes(b.ref)).map((b) => b.ref);
  // `--ignore-missing`: a new branch without a commit has no HEAD
  const taken = ask(["rev-list", "-1", "--ignore-missing", "--stdin"], ["HEAD", ...without, ...have.map((b) => `^${b.ref}`), "--", name, ""].join("\n"));
  if (!taken) return null;
  return taken.length ? [] : have.map(({ ref, text }) => ({ branch: ref.replace(/^refs\/(heads|remotes)\//, ""), text, usual: usual.includes(ref) }));
}

/** The answers of `git cat-file --batch`, one for each line that it was asked: the text, or null where there is no such file. */
function texts(out) {
  const found = [];
  for (let at = 0, end; (end = out.indexOf("\n", at)) >= 0;) {
    const [, kind, size] = out.toString("utf8", at, end).split(" ");
    found.push(kind === "blob" ? out.toString("utf8", end + 1, end + 1 + Number(size)) : null);
    at = end + 1 + (size ? Number(size) + 1 : 0);
  }
  return found;
}

const notARepo = (dir, app) => ({
  app, root: dir, isRepo: false, branch: null, detached: false, upstream: null, remoteUrl: null, host: null, webUrl: null,
  ahead: 0, behind: 0, fetchedAt: null, dirty: false, changed: [], changedCount: 0, lastCommit: null, log: [],
});

/**
 * @param {string} dir
 * @param {{ app?: string | null, fetch?: boolean, elsewhere?: boolean }} [opts] `elsewhere`: an app that is linked to another dashboard.
 *   >>> RULE (#card1715): its commits and its changed files are for that one, and are not even read here. Its name, branch and address
 *   are in the list of the bench anyway.
 * @returns {Promise<object>} a GitRepoState (+ `remoteUrl`, which the server reduces to host + webUrl;
 *          + `fetchError` when `fetch` was asked for and failed)
 */
export async function repoState(dir, { app = null, fetch = false, elsewhere = false } = {}) {
  const root = await repoRoot(dir);
  if (!root) return notARepo(dir, app);
  const guard = await repoGuard(root);

  // `symbolic-ref` names the branch even before its first commit; it fails only on a detached HEAD.
  const branch = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])) || null;
  const remote = await rawRemote(root, branch);
  if (elsewhere) return { ...notARepo(dir, app), root, isRepo: true, elsewhere, branch, detached: !branch, remoteUrl: sanitizeRemote(remote.url) };

  let fetchError = null, fetchedNow = false;
  if (fetch) {
    if (!remote.name) fetchError = "no remote to fetch from";
    else if (guard.unread) fetchError = "not fetched: phd could not read this repository's own .git/config to check what it would run (git failed or timed out, or the file is too large), and it does not fetch without that check. Run git fetch yourself, then phd git";
    else if (guard.noFetch.length) fetchError = `not fetched: this repository's own .git/config sets ${guard.noFetch.join(", ")}, which runs a program, writes a file or changes who the connection is made to, and phd does not let a repository's config do that. Run git fetch yourself, then phd git`;
    else if ((await git(root, ["fetch", "--quiet", "--prune", "--no-recurse-submodules", ...guard.fetchArgs, remote.name], { timeoutMs: 60_000, guard: guard.args })) === null) fetchError = `git fetch ${remote.name} failed (no network, or it needs a credential)`;
    else fetchedNow = true;
  }

  const upstream = branch ? await git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]) : null;
  let ahead = 0, behind = 0, upstreamHash = null, comparisonKnown = false;
  const trackedBranch = upstream && remote.name && upstream.startsWith(remote.name + "/") ? upstream.slice(remote.name.length + 1) : null;
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
  let committedDiff = null;
  if (trackedBranch && head) {
    upstreamHash = await git(root, ["rev-parse", "--verify", "@{u}"]);
    if (upstreamHash && /^[0-9a-f]{40,64}$/.test(upstreamHash) && /^[0-9a-f]{40,64}$/.test(head)) {
      const lr = await git(root, ["rev-list", "--left-right", "--count", upstreamHash + "..." + head]);
      if (lr && /^\d+\s+\d+$/.test(lr)) {
        [behind, ahead] = lr.split(/\s+/).map(Number);
        comparisonKnown = true;
      }
      if (guard.ok && (ahead || behind)) {
        // Only status and path, never a patch or the contents of a changed file.
        const raw = await git(root, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-status", "-z", upstreamHash, head, "--"], { raw: true, guard: guard.args });
        if (raw !== null) {
          const fields = raw.split("\0");
          const files = [];
          for (let i = 0; i + 1 < fields.length && files.length < MAX_CHANGED; i += 2) {
            files.push({ code: fields[i], path: printable(fields[i + 1]) });
          }
          committedDiff = { count: Math.floor(fields.length / 2), files };
        }
      }
    }
  }

  const status = guard.ok ? await git(root, ["status", "--porcelain=v1", "-z", "--ignore-submodules=dirty"], { raw: true, guard: guard.args }) : null;
  const all = parsePorcelainZ(status);
  const log = parseLog(await git(root, ["log", "--no-show-signature", "-z", "-n", String(MAX_LOG), `--format=${FORMAT}`], { raw: true, guard: guard.args }));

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
    upstream: upstream || null, trackedBranch, upstreamHash,
    comparisonKnown: comparisonKnown && head === log[0]?.hash,
    committedDiff: head === log[0]?.hash ? committedDiff : null,
    statusKnown: status !== null, fetchFailed: !!fetchError,
    remoteUrl, ...describeRemote(remoteUrl),
    ahead, behind, fetchedAt,
    dirty: all.length > 0, changed: all.slice(0, MAX_CHANGED), changedCount: all.length,
    lastCommit: log[0] ?? null, log,
    ...(fetchError ? { fetchError } : {}),
  };
}

/**
 * Every repository of a project.
 * @param {{ root: string, bench?: string | null, frappeApp?: string | null, fetch?: boolean, elsewhere?: (dir: string) => boolean }} where
 *   `bench` set → one entry per app under `<bench>/apps` that is a git repo (the project's own app first), without its worktrees;
 *   otherwise the single repository at `root`.
 * @returns {Promise<{ repos: object[], left: string[] }>}  `left`: the apps that the report has no room for
 */
export async function projectRepos({ root, bench = null, frappeApp = null, fetch = false, elsewhere = () => false }) {
  if (!bench) return { repos: [await repoState(root, { fetch })], left: [] };
  let names = [];
  try {
    names = readdirSync(path.join(bench, "apps"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith(".") && existsSync(path.join(bench, "apps", d.name, ".git")))
      .map((d) => d.name).sort();
  } catch { /* no apps/ */ }
  names = await appsAmong(bench, names);
  if (frappeApp && names.includes(frappeApp)) names = [frappeApp, ...names.filter((n) => n !== frappeApp)];
  const left = names.splice(MAX_REPOS), out = new Array(names.length);
  let next = 0;
  // a few at a time: a bench has a dozen apps and each state is ~8 short git calls
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
    for (let i = next++; i < names.length; i = next++) { const dir = path.join(bench, "apps", names[i]); out[i] = await repoState(dir, { app: names[i], fetch, elsewhere: elsewhere(dir) }); }
  }));
  return { repos: out, left };
}

/** Refuse to publish a different branch, detached checkout or a rolled-back history. */
export async function documentationGit(root, prior = {}) {
  if (!(await repoRoot(root))) return null;
  const branch = await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
  const sameLine = !prior.head || (head && /^[a-f0-9]{40,64}$/.test(prior.head) &&
    (head === prior.head || await git(root, ["merge-base", "--is-ancestor", prior.head, head]) !== null));
  return { branch, head, safe: !!branch && (!prior.branch || prior.branch === branch) && !!sameLine };
}
