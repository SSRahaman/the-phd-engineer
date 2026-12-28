/**
 * Native Frappe awareness — recognise a Frappe **bench** and its **apps** on disk, read-only.
 * A bench is the working tree `bench init` builds: an `apps/` folder (each app a git repo), a
 * `sites/` folder (each site a directory), a `Procfile`, `env/`, `config/`.
 *
 * Ported from the dashboard's `frappeScan.ts` + `benchApps.ts` + `appTree.ts` + `frappeApps.ts`.
 * The result is the `FrappeFacet` PUT to `/api/projects/{id}/facets/frappe`.
 *
 * >>> WHY on-disk, not `bench` CLI: reading the tree is safe, needs no Python env, and works
 * even when the bench isn't running. We surface what a Frappe dev checks by hand — which apps are
 * installed, their version + branch, and which sites exist. Bounded + read-only.
 *
 * >>> RULE (user directive): the default Frappe apps — the framework itself and the official
 * Frappe-org apps that ship with a bench — are READ-ONLY to the AI. `core: true` is how the
 * dashboard (and through it, Claude) knows. It is decided by the git REMOTE first — an app under
 * github.com/frappe is a Frappe default even when its name is not on the list — and by the
 * curated name list second. Judging by name alone is how `offsite_backups` was once mistaken for
 * an editable app.
 *
 * >>> SECURITY: bench embeds credentials right in the app remotes
 * (`https://ghp_XXXX@github.com/org/app.git`). The raw URL is used only to decide `core`; what
 * leaves this module is `sanitizeRemote()`'d.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { sanitizeRemote } from "../remoteUrl.mjs";

/** Apps that ship WITH Frappe / a bench (framework + official Frappe-org apps). Read-only. */
export const FRAPPE_CORE = new Set([
  "frappe", "erpnext", "payments", "hrms", "builder", "insights", "lms", "helpdesk",
  "wiki", "gameplan", "print_designer", "webshop", "india_compliance", "crm", "drive",
  "raven", "education", "healthcare", "lending", "hospitality", "frappe_docs",
  "offsite_backups", "india_payroll",
]);
export const isCoreApp = (name) => FRAPPE_CORE.has(String(name).trim().toLowerCase());
/** A git remote under the official Frappe org — https (incl. an embedded token) and ssh forms. */
export const isFrappeOrgUrl = (url) => !!url && /(?:@|\/\/)github\.com[:/]frappe\//i.test(url);
export const isFrappeApp = (name, ...remoteUrls) => isCoreApp(name) || remoteUrls.some(isFrappeOrgUrl);

export const isAppName = (s) => /^[a-z][a-z0-9_]*$/i.test(s) && s.length <= 100;

/* Folders that are never an app's "module": heavy, generated, or not source (from `appTree.ts`). */
const SKIP = new Set([
  "node_modules", ".git", "__pycache__", ".venv", "venv", "dist", "build", ".next",
  "public", ".cache", "coverage", ".pytest_cache", ".mypy_cache", "site-packages",
]);

const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };

/** Version from an app's `<app>/<module>/__init__.py` (`__version__ = "x"`). */
async function appVersion(appDir, name) {
  const mod = name.replace(/-/g, "_"); // app "frappe" → module "frappe"; "hrms" etc.
  for (const cand of [path.join(appDir, name, "__init__.py"), path.join(appDir, mod, "__init__.py")]) {
    try {
      const m = (await readFile(cand, "utf8")).match(/__version__\s*=\s*["']([^"']+)["']/);
      if (m) return m[1];
    } catch { /* try the next candidate */ }
  }
  return null;
}

/**
 * Where an app's git data is. Usually `.git` is a folder. In a submodule or a worktree it is a file
 * that names the folder, and a worktree keeps `config` in the main repository (`commondir`).
 * → `{ own, shared }`: `HEAD` is in `own`, `config` in `shared`.
 */
export async function gitDirs(appDir) {
  const at = path.join(appDir, ".git");
  let own = at;
  try { const m = /^gitdir:\s*(.+)$/m.exec(await readFile(at, "utf8")); if (m) own = path.resolve(appDir, m[1].trim()); } catch { /* a folder, or not a repository */ }
  let shared = own;
  try { shared = path.resolve(own, (await readFile(path.join(own, "commondir"), "utf8")).trim()); } catch { /* not a worktree */ }
  return { own, shared };
}

/** The folders in `apps/` that can be an app of the bench. A link (`bench get-app --soft-link`) is none here: nothing follows it. */
const foldersIn = async (bench) => (await readdir(path.join(bench, "apps"), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && isAppName(d.name)).map((d) => d.name);

/** `gitDirs` of the folders `names` in `apps/`, by their real ways: over a symbolic link two of them would not be the same. */
const reposOf = (bench, names) => Promise.all(names.map(async (name) => {
  const real = (dir) => realpath(dir).catch(() => dir), { own, shared } = await gitDirs(path.join(bench, "apps", name));
  return { name, own: await real(own), shared: await real(shared) };
}));

/**
 * Which of the folders `names` in `apps/` are apps of the bench: not a second working copy (`git worktree`) of another one there. What is in
 * that belongs to a branch that nobody merged (#card1717). A worktree of a repository somewhere else stays: here it is the only copy.
 */
export async function appsAmong(bench, names) {
  const at = await reposOf(bench, names), apps = new Set(at.filter((a) => a.own === a.shared).map((a) => a.own));
  return at.filter((a) => a.own === a.shared || !apps.has(a.shared)).map((a) => a.name);
}

/**
 * The app that the folder `name` in `apps/` belongs to: `name`, or the app beside it whose second working copy it is. It looks where
 * `scanBench` looks: the pages take their apps from that list, and a note for any other one is on none of them.
 * >>> RULE: it reads files and asks Git nothing. A hook waits for the answer before it asks for the brief.
 */
export async function appOf(bench, name) {
  const [{ own, shared }] = await reposOf(bench, [name]);
  return own === shared ? name : (await reposOf(bench, await foldersIn(bench))).find((a) => a.own === shared)?.name ?? name;
}

/** Current branch from an app's `HEAD` (`ref: refs/heads/<branch>`). */
export async function gitBranch(appDir) {
  try {
    const head = (await readFile(path.join((await gitDirs(appDir)).own, "HEAD"), "utf8")).trim();
    const m = head.match(/ref:\s*refs\/heads\/(.+)$/);
    return m ? m[1] : head.slice(0, 8); // detached HEAD → short hash
  } catch { return null; }
}

/** `{ origin: url, upstream: url, … }` read from an app's git `config` — no git process needed. */
async function gitRemotes(appDir) {
  const remotes = {};
  try {
    const cfg = await readFile(path.join((await gitDirs(appDir)).shared, "config"), "utf8");
    let current = null;
    for (const line of cfg.split(/\r?\n/)) {
      const section = /^\s*\[remote\s+"([^"]+)"\]/.exec(line);
      if (section) { current = section[1]; continue; }
      if (/^\s*\[/.test(line)) { current = null; continue; }
      const url = /^\s*url\s*=\s*(.+)$/i.exec(line);
      if (current && url && !remotes[current]) remotes[current] = url[1].trim();
    }
  } catch { /* not a repo, or unreadable */ }
  return remotes;
}

/** Is the app in this folder one of Frappe's own (read-only)? By its git remotes first, then its name. */
export const isStockApp = async (appDir) => isFrappeApp(path.basename(appDir), ...Object.values(await gitRemotes(appDir)));

/** An app's top-level source folders (api, doctype, report…) — what the Features tab lists for it. */
async function appModules(appDir, name) {
  for (const pkg of [...new Set([name, name.replace(/-/g, "_")])]) {
    let entries;
    try { entries = await readdir(path.join(appDir, pkg), { withFileTypes: true }); } catch { continue; }
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)).map((e) => e.name).sort();
  }
  return [];
}

/**
 * Where `dir` sits relative to a bench: the bench root itself, or inside `<bench>/apps/<app>`.
 * @returns {Promise<{ bench: string, app: string | null } | null>}
 */
export async function benchContext(dir) {
  const abs = path.resolve(dir);
  if (await isBench(abs)) return { bench: abs, app: null };
  let cur = abs;
  for (let i = 0; i < 12; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    if (path.basename(parent) === "apps" && await isBench(path.dirname(parent))) return { bench: path.dirname(parent), app: path.basename(cur) };
    cur = parent;
  }
  return null;
}

/** What only a bench has. `bench init` makes all three. */
const SIGNS = [["apps", "frappe"], ["sites", "apps.txt"], ["sites", "common_site_config.json"]];

/**
 * Is this folder a bench?
 * >>> RULE: a folder `sites` or a `Procfile` beside `apps` says nothing. A Django project has them too: it was taken for a
 * bench, and none of its Git state was sent (#card1667).
 * >>> RULE: any one sign is enough. `apps/frappe` can be a link (`bench get-app --soft-link`), also one to a disk that is not
 * there at the moment. A bench that is not known as one gets a repository that takes its passwords.
 */
export async function isBench(root) {
  if (!await exists(path.join(root, "apps"))) return false;
  return (await Promise.all(SIGNS.map((sign) => exists(path.join(root, ...sign))))).includes(true);
}

/**
 * The package of the Frappe app in this folder, or null.
 * >>> WHY by its `hooks.py`: a clone can have any name. `app_name` in that file is what `bench new-app` writes, and a Python
 * project can have a file of that name without it.
 */
async function packageOf(root) {
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && isAppName(d.name) && !SKIP.has(d.name)).map((d) => d.name);
  for (const name of folders.sort((a, b) => Number(b === path.basename(root)) - Number(a === path.basename(root)))) {
    if (/^app_name\s*=/m.test(await readFile(path.join(root, name, "hooks.py"), "utf8").catch(() => ""))) return name;
  }
  return null;
}

/** A single Frappe app (not a bench)? It has a top-level `hooks.py`, or one in its package. */
export async function isFrappeAppDir(root) {
  return await exists(path.join(root, "hooks.py")) || await exists(path.join(root, path.basename(root).replace(/-/g, "_"), "hooks.py")) || Boolean(await packageOf(root));
}

/** The Frappe app that is linked without its bench: `{ name, dir, branch }`, or null. Never one of Frappe's own. */
export async function loneApp(root) {
  const name = await packageOf(root);
  return !name || isFrappeApp(name, ...Object.values(await gitRemotes(root))) ? null : { name, dir: root, branch: await gitBranch(root) };
}

/**
 * Is this folder a bench, or a Frappe app? The one thing `stacks/registry.json` cannot spell as a
 * file name, so stack detection is handed this check (`detectStacks(root, { special: { frappe } })`).
 */
export const isBenchOrApp = async (dir) => Boolean(await benchContext(dir)) || await isFrappeAppDir(dir);

const MAX_APPS = 80, MAX_MODULES = 80, MAX_SITES = 100;

/**
 * Scan a bench into the FrappeFacet payload: `{ bench, apps: [{ name, version, branch, core, remoteUrl, modules }], sites }`.
 * Returns null when `root` is not a bench.
 * `found` counts all there are, as in `walkProject`: `{ apps, modules: { <app>: 83 }, sites }`. It is no part of the list, because that is sent as it is.
 */
export async function scanBench(root, found = {}) {
  if (!(await isBench(root))) return null;
  const apps = [], names = await appsAmong(root, await foldersIn(root));
  Object.assign(found, { apps: names.length, modules: {} });
  for (const name of names.slice(0, MAX_APPS)) {
    const appDir = path.join(root, "apps", name), modules = await appModules(appDir, name);
    found.modules[name] = modules.length;
    const remotes = await gitRemotes(appDir);
    const raw = remotes.origin ?? remotes.upstream ?? Object.values(remotes)[0] ?? null;
    apps.push({
      name,
      version: await appVersion(appDir, name),
      branch: await gitBranch(appDir),
      core: isFrappeApp(name, ...Object.values(remotes)),
      remoteUrl: sanitizeRemote(raw),
      modules: modules.slice(0, MAX_MODULES),
    });
  }
  apps.sort((a, b) => (a.name === "frappe" ? -1 : b.name === "frappe" ? 1 : a.name.localeCompare(b.name)));

  // As bench itself tells them: `sites/` also holds `assets` and what other tools keep there, such as `flow-server` (#card1659).
  const inSites = (await readdir(path.join(root, "sites"), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const sites = [];
  for (const name of inSites) if (await exists(path.join(root, "sites", name, "site_config.json"))) sites.push(name);
  found.sites = sites.length;

  return { bench: root, apps, sites: sites.slice(0, MAX_SITES) };
}
