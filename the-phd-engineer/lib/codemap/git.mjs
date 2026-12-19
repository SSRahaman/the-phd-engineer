/**
 * git for the code map (§8.2 "Git calls"): `rev-parse`, `symbolic-ref`, `status` for the freshness
 * signature, `ls-files` for the file list and `log` for the recent-commit seeds.
 *
 * >>> WHY its own runner: `lib/git.mjs`'s `git()` is module-private, with a 15 s timeout and a
 * 32 MB buffer. A 30,000-file `ls-files -z` needs more room and a hook needs a 300 ms deadline, so
 * this module runs git itself, with the same hardening imported from `lib/git.mjs`: `SAFE_CONFIG`
 * on every call, `gitEnv()`, an argument array (never a shell string), and `repoGuard()` before
 * any `status`.
 * >>> FAIL CLOSED (as `lib/git.mjs`): when the guard is not ok or the repository's config could
 * not be read, `status` is never run; the caller uses the non-git signature instead (§8.2 step 1).
 * >>> WHY the guard is cached with config mtimes: hooks call this on every prompt, and the guard
 * costs two git runs. The result is reused while `.git/config` and `config.worktree` keep their
 * modification times; any change to either re-reads it.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { SAFE_CONFIG, gitEnv, parsePorcelainZ, repoGuard } from "../git.mjs";

export const BACKGROUND_MS = 30_000;
export const HOOK_MS = 300;
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Run git in `cwd`. Resolves `{ ok, out, timedOut }`; never rejects.
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ timeoutMs?: number, guard?: string[] }} [o]
 */
export function runGit(cwd, args, { timeoutMs = BACKGROUND_MS, guard = [] } = {}) {
  return new Promise((resolve) => {
    execFile("git", [...SAFE_CONFIG, ...guard, ...args], { cwd, env: gitEnv(), timeout: timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "buffer" }, (error, stdout) => {
      if (error) return resolve({ ok: false, out: "", timedOut: error.killed === true || error.signal === "SIGTERM" });
      resolve({ ok: true, out: stdout.toString("utf8"), timedOut: false });
    });
  });
}

/**
 * Where `root` sits in git: `{ top, prefix }` (the work tree root and the scope's path inside it,
 * "" or "a/b/"), or null outside a work tree.
 * >>> Like `lib/git.mjs` `repoRoot`: a work tree whose top has no `.git` of its own (a planted
 * `core.worktree` pointing at a parent folder) is not taken.
 */
export async function workTree(root, timeoutMs = BACKGROUND_MS) {
  const r = await runGit(root, ["rev-parse", "--show-toplevel", "--show-prefix"], { timeoutMs });
  if (!r.ok) return null;
  const [top, prefix = ""] = r.out.split("\n");
  if (!top) return null;
  try { statSync(path.join(top, ".git")); } catch { return null; }
  return { top, prefix: prefix.trim() };
}

/** HEAD's commit, or null (outside git, an unborn branch, a failure). */
export async function headOf(root, timeoutMs = BACKGROUND_MS) {
  const r = await runGit(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { timeoutMs });
  const h = r.out.trim();
  return r.ok && /^[0-9a-f]{40}$/.test(h) ? h : null;
}

/** The current branch, or "(detached)". */
export async function branchOf(root, timeoutMs = BACKGROUND_MS) {
  const r = await runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"], { timeoutMs });
  const b = r.out.trim();
  return r.ok && b ? b : "(detached)";
}

/** Modification times of the files `repoGuard` reads (its cache key). */
async function configMtimes(root, timeoutMs) {
  const r = await runGit(root, ["rev-parse", "--git-path", "config", "--git-path", "config.worktree"], { timeoutMs });
  if (!r.ok) return null;
  return r.out.split("\n").filter(Boolean).map((p) => {
    try { return statSync(path.resolve(root, p)).mtimeMs; } catch { return 0; }
  });
}

/**
 * `repoGuard(root)`, reused from `cached` while the repository's config files keep their mtimes.
 * → `{ args, ok, unread, cfgMtimes }` (what `state.json` keeps as `guard`).
 */
export async function guardFor(root, cached, timeoutMs = BACKGROUND_MS) {
  const cfgMtimes = await configMtimes(root, timeoutMs);
  if (cached && cfgMtimes && JSON.stringify(cached.cfgMtimes) === JSON.stringify(cfgMtimes) && Array.isArray(cached.args)) return cached;
  const g = await repoGuard(root);
  return { args: g.args, ok: g.ok, unread: g.unread, cfgMtimes: cfgMtimes || [] };
}

/**
 * `git status --porcelain=v1 -z --untracked-files=all -- .` from the scope root, as paths
 * relative to the scope. Null when the guard forbids `status` or git fails or times out.
 * @returns {Promise<{ entries: Array<{ code: string, path: string }>, raw: string } | null>}
 */
export async function scopeStatus(root, tree, guard, timeoutMs = BACKGROUND_MS) {
  if (!guard || !guard.ok || guard.unread) return null;
  const r = await runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--", "."], { timeoutMs, guard: guard.args });
  if (!r.ok) return null;
  const prefix = tree?.prefix || "";
  const entries = parsePorcelainZ(r.out)
    .map((e) => ({ code: e.code, path: e.path.startsWith(prefix) ? e.path.slice(prefix.length) : null }))
    .filter((e) => e.path);
  return { entries, raw: r.out };
}

/**
 * Tracked and untracked, not ignored, files under the scope root (§8.3), relative to it, each
 * once: an unmerged path is listed once per stage during a conflict.
 * >>> `ls-files` reads the index and the work tree's names only; it runs no filter and no
 * fsmonitor, so it needs no guard beyond SAFE_CONFIG.
 */
export async function lsFiles(root, timeoutMs = BACKGROUND_MS) {
  const r = await runGit(root, ["ls-files", "-co", "--exclude-standard", "-z", "--", "."], { timeoutMs });
  if (!r.ok) return null;
  return [...new Set(r.out.split("\0").filter(Boolean))];
}

/**
 * Files changed in the last `n` commits on HEAD, as `[rel, i]` (i = 0 for HEAD itself), relative
 * to the scope root (§6.2 seeds, recorded at refresh).
 */
export async function recentFiles(root, n = 5, timeoutMs = BACKGROUND_MS) {
  const r = await runGit(root, ["log", "--no-show-signature", "-n", String(n), "-z", "--format=%x01%H", "--name-only", "--relative", "--no-renames", "--", "."], { timeoutMs });
  if (!r.ok) return [];
  const out = [];
  let i = -1;
  for (const field of r.out.split("\0")) {
    for (const line of field.split("\n")) {
      if (line.startsWith("\x01")) { i++; continue; }
      if (line && i >= 0 && i < n) out.push([line, i]);
    }
  }
  return out;
}
