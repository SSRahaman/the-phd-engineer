import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isFrappeApp } from "@/lib/frappeApps";
import { normalizeRepoUrl, type GitStatus } from "@/lib/git";

const run = promisify(execFile);

/*
  Bench-wide APP git management — the "update your apps" view.

  A Frappe bench hosts many apps under <bench>/apps/<app>, each its OWN git repo. This lists them
  with their remote + branch (+ how far behind, and the incoming commits, when checked), flags the
  CORE Frappe apps (they update from Frappe's official remotes) vs YOUR apps (which may need a git
  URL assigned). Updates themselves are the NATIVE `bench update [--apps …]` (pull + patches +
  build + migrate), run through the gated command runner in the UI — never a raw git pull.

  >>> Same security posture as lib/git.ts: every call uses execFile with an ARGV array (never a
  shell string), GIT_TERMINAL_PROMPT=0 + timeouts so a private repo with no ambient auth FAILS
  FAST instead of hanging, and the app name is validated so it can't escape apps/.
*/

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never" };
const isAppName = (s: string) => /^[a-z][a-z0-9_]*$/i.test(s) && s.length <= 100;
const appsDir = (bench: string) => join(bench, "apps");
const appPath = (bench: string, app: string) => join(appsDir(bench), app);

/*
  >>> SECURITY (token scrub): bench embeds credentials right in the app remotes — e.g.
  `https://ghp_XXXX@github.com/org/app.git`. So we must NEVER return a raw remote URL or raw git
  output to the client: `normalizeRepoUrl` already drops the `user@` when producing webUrl, and
  `scrub()` masks any inline credential / token that could ride in error output.
*/
const scrub = (s: string): string =>
  s.replace(/\/\/[^/@\s]+@/g, "//***@")
    .replace(/gh[posru]_[A-Za-z0-9]{20,}/g, "***")
    .replace(/glpat-[A-Za-z0-9_-]{20,}/g, "***");

export interface BenchApp {
  name: string;
  path: string;
  core: boolean;                 // a default Frappe app (updates from Frappe's own remote)
  isRepo: boolean;
  branch?: string;
  remoteName?: string | null;    // the remote we'd pull from (origin/upstream) — a NAME, never a URL
  host?: GitStatus["host"];
  webUrl?: string | null;        // token-STRIPPED browsable URL
  hasRemote: boolean;            // false → this app has NO remote and needs a git URL assigned
  dirty?: boolean;
  behind?: number;               // only when checked (a fetch was done): commits available to pull
  ahead?: number;
  changelog?: string[];          // when checked & behind: the incoming commit subjects ("dive into the changes")
}

async function tryGit(cwd: string, args: string[], timeout = 10000): Promise<string | null> {
  try { return (await run("git", args, { cwd, env: ENV, timeout, maxBuffer: 4 * 1024 * 1024 })).stdout.toString().trim(); }
  catch { return null; }
}

async function appGit(bench: string, name: string, check: boolean): Promise<BenchApp> {
  const path = appPath(bench, name);
  const base: BenchApp = { name, path, core: isFrappeApp(name), isRepo: false, hasRemote: false };
  if ((await tryGit(path, ["rev-parse", "--is-inside-work-tree"])) !== "true") return base;

  const branchRaw = await tryGit(path, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const remoteNames = ((await tryGit(path, ["remote"])) || "").split("\n").map((r) => r.trim()).filter(Boolean);
  const upstream = await tryGit(path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]); // e.g. "upstream/version-16"
  // The remote we'd actually pull from: the tracking branch's remote, else origin, else upstream, else the first.
  const trackRemote = upstream ? upstream.split("/")[0] : null;
  const pick = (trackRemote && remoteNames.includes(trackRemote)) ? trackRemote
    : remoteNames.includes("origin") ? "origin"
    : remoteNames.includes("upstream") ? "upstream"
    : remoteNames[0] ?? null;
  const rawUrl = pick ? await tryGit(path, ["remote", "get-url", pick]) : null; // may carry a token — NEVER returned
  const { host, webUrl } = normalizeRepoUrl(rawUrl);                            // webUrl is token-stripped
  const porcelain = await tryGit(path, ["status", "--porcelain"]);

  let behind: number | undefined, ahead: number | undefined, changelog: string[] | undefined;
  if (check && pick) {
    await tryGit(path, ["fetch", "--quiet", "--prune", pick], 30000);
    if (upstream) {
      const lr = await tryGit(path, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
      if (lr) { const [b, a] = lr.split(/\s+/).map(Number); behind = b; ahead = a; }
      // The incoming commits (what an update would bring) — Frappe Cloud's "dive into the changes".
      // Count merges too, so the list length matches `behind` (no spurious "…and N more").
      if (behind && behind > 0) {
        const log = await tryGit(path, ["log", "--pretty=format:%h %s", "-20", "HEAD..@{u}"]);
        changelog = (log || "").split("\n").filter(Boolean).map((l) => scrub(l).slice(0, 200));
      }
    }
  }
  return {
    ...base, isRepo: true,
    // core resolved WITH the remote — an app under the Frappe org (e.g. offsite_backups) is a
    // Frappe default even though its name isn't in the curated core list.
    core: isFrappeApp(name, rawUrl),
    branch: branchRaw && branchRaw !== "HEAD" ? branchRaw : undefined,
    remoteName: pick, host, webUrl, hasRemote: remoteNames.length > 0,
    dirty: !!(porcelain && porcelain.length), behind, ahead, changelog,
  };
}

/** List the bench's apps with git state. `check` fetches each remote so `behind` is real (slower). */
export async function listBenchApps(bench: string, opts?: { check?: boolean }): Promise<BenchApp[]> {
  let names: string[] = [];
  try {
    const ents = await readdir(appsDir(bench), { withFileTypes: true });
    names = ents.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
  } catch { return []; }
  return Promise.all(names.map((n) => appGit(bench, n, !!opts?.check)));
}

/** Assign (or change) an app's `origin` remote — so "your app" can be pulled/updated. */
export async function setAppRemote(bench: string, app: string, url: string): Promise<{ ok: boolean; output: string }> {
  if (!isAppName(app)) return { ok: false, output: "Invalid app name." };
  const u = url.trim();
  if (!/^https?:\/\//.test(u) && !/^git@/.test(u) && !/^ssh:\/\//.test(u)) return { ok: false, output: "Enter a valid git URL (https://… or git@…)." };
  const path = appPath(bench, app);
  if ((await tryGit(path, ["rev-parse", "--is-inside-work-tree"])) !== "true") return { ok: false, output: "That app folder isn't a git repository." };
  const existing = (await tryGit(path, ["remote"])) || "";
  const has = existing.split("\n").some((r) => r.trim() === "origin");
  const res = await tryGit(path, ["remote", has ? "set-url" : "add", "origin", u]);
  if (res === null) return { ok: false, output: "Could not set the remote." };
  // >>> Never echo the raw typed URL (it may carry a token). Show the token-STRIPPED webUrl, or a
  // generic message when the URL has no parseable path — and scrub as belt-and-braces.
  const { webUrl } = normalizeRepoUrl(u);
  return { ok: true, output: scrub(webUrl ? `origin → ${webUrl}` : "Remote set.") };
}

// >>> App UPDATES are NOT done here with a raw `git pull` — they go through the gated command
// runner as the NATIVE `bench update [--apps …]` (pull + patches + build + migrate), so the user
// sees the exact command, confirms, and gets the whole safe flow. See planFor('frappe-update').

/**
 * The bench CLI's OWN version (`bench --version`) vs the latest frappe-bench on PyPI — this powers
 * the "update the bench TOOL" prompt (the "A newer version of bench is available: X → Y" line bench
 * itself prints). Distinct from `bench update`, which updates the apps. Read-only.
 */
export async function benchCliVersion(bench: string): Promise<{ current: string | null; latest: string | null; updateAvailable: boolean }> {
  let current: string | null = null, latest: string | null = null;
  try {
    const { stdout } = await run("bench", ["--version"], { cwd: bench, env: ENV, timeout: 20000 });
    current = (stdout.toString().match(/\d+\.\d+\.\d+/) ?? [null])[0];
  } catch { /* bench not on PATH / not a bench */ }
  try {
    const res = await fetch("https://pypi.org/pypi/frappe-bench/json", { signal: AbortSignal.timeout(8000) });
    if (res.ok) { const j = (await res.json()) as { info?: { version?: string } }; latest = j.info?.version ?? null; }
  } catch { /* offline / PyPI unreachable */ }
  return { current, latest, updateAvailable: !!(current && latest && current !== latest) };
}
