import "server-only";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, basename } from "node:path";
import { isFrappeApp } from "./frappeApps";

/*
  Native local-Frappe awareness — recognise a Frappe **bench** and its **apps** on disk,
  read-only. A bench is the working tree `bench init` builds: an `apps/` folder (each app a
  git repo), a `sites/` folder (each site a directory), a `Procfile`, `env/`, `config/`.

  >>> WHY on-disk, not `bench` CLI: reading the tree is safe, needs no Python env, and works
  even when the bench isn't running. We surface what a Frappe dev checks by hand — which
  apps are installed, their version + branch, and which sites exist. Bounded + read-only.
*/

export interface FrappeApp { name: string; version: string | null; branch: string | null; core: boolean }
export interface FrappeScan {
  path: string;
  isBench: boolean;
  /** True when the folder is a single Frappe APP (a `hooks.py`), not a whole bench. */
  isApp: boolean;
  appName?: string;
  apps: FrappeApp[];
  sites: string[];
}

const exists = async (p: string) => { try { await stat(p); return true; } catch { return false; } };

/** Version from an app's `<app>/<module>/__init__.py` (`__version__ = "x"`). */
async function appVersion(appDir: string, name: string): Promise<string | null> {
  const mod = name.replace(/-/g, "_"); // app "frappe" → module "frappe"; "hrms" etc.
  for (const cand of [join(appDir, name, "__init__.py"), join(appDir, mod, "__init__.py")]) {
    try {
      const m = (await readFile(cand, "utf8")).match(/__version__\s*=\s*["']([^"']+)["']/);
      if (m) return m[1];
    } catch { /* try the next candidate */ }
  }
  return null;
}

/** Current branch from an app's `.git/HEAD` (`ref: refs/heads/<branch>`). */
async function gitBranch(appDir: string): Promise<string | null> {
  try {
    const head = (await readFile(join(appDir, ".git", "HEAD"), "utf8")).trim();
    const m = head.match(/ref:\s*refs\/heads\/(.+)$/);
    return m ? m[1] : head.slice(0, 8); // detached HEAD → short hash
  } catch { return null; }
}

/** Every remote url from an app's `.git/config` — read on-disk, so we can tell if it's a Frappe-org
 *  app (read-only) even when its NAME isn't in the curated core list. */
async function gitRemoteUrls(appDir: string): Promise<string[]> {
  try {
    const cfg = await readFile(join(appDir, ".git", "config"), "utf8");
    return [...cfg.matchAll(/^\s*url\s*=\s*(.+)$/gim)].map((m) => m[1].trim());
  } catch { return []; }
}

/** Scan a folder: a Frappe bench (apps + sites), a single app, or neither. Read-only. */
export async function scanBench(root: string): Promise<FrappeScan> {
  const hasApps = await exists(join(root, "apps"));
  const isBench = hasApps && (
    await exists(join(root, "sites")) ||
    await exists(join(root, "Procfile")) ||
    await exists(join(root, "apps.txt")) ||
    await exists(join(root, "sites", "apps.txt"))
  );

  if (!isBench) {
    // A single app? (a Frappe app has a top-level or one-level-down hooks.py)
    let isApp = await exists(join(root, "hooks.py"));
    if (!isApp) {
      const sub = join(root, basename(root).replace(/-/g, "_"));
      isApp = await exists(join(sub, "hooks.py"));
    }
    return { path: root, isBench: false, isApp, appName: isApp ? basename(root) : undefined, apps: [], sites: [] };
  }

  const appDirs = (await readdir(join(root, "apps"), { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && !d.name.startsWith("."));
  const apps: FrappeApp[] = [];
  for (const d of appDirs.slice(0, 100)) {
    const appDir = join(root, "apps", d.name);
    apps.push({ name: d.name, version: await appVersion(appDir, d.name), branch: await gitBranch(appDir), core: isFrappeApp(d.name, ...(await gitRemoteUrls(appDir))) });
  }
  apps.sort((a, b) => (a.name === "frappe" ? -1 : b.name === "frappe" ? 1 : a.name.localeCompare(b.name)));

  const sites = (await readdir(join(root, "sites"), { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && d.name !== "assets" && !d.name.startsWith("."))
    .map((d) => d.name).slice(0, 100).sort();

  return { path: root, isBench: true, isApp: false, apps, sites };
}
