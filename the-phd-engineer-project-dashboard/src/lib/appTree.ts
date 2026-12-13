import "server-only";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/*
  The directories and .md docs of ONE Frappe bench app — read straight from disk.

  >>> WHY this exists: the project INDEX only covers the project's own app (`codeRoot`), so every
  per-app surface that asks "which module/dir?" or "which docs?" was answering for the wrong app
  whenever another app was in scope — a task raised against `yoddha` offered `chaizup_toc`'s
  folders, and Docs listed the project app's README files. This scans the SELECTED app instead.

  >>> Bounded + read-only: depth- and visit-capped, skips the heavy/generated folders, and the app
  name is validated by the caller so it can never escape `<bench>/apps/`.
*/

const SKIP = new Set([
  "node_modules", ".git", "__pycache__", ".venv", "venv", "dist", "build", ".next",
  "public", ".cache", "coverage", ".pytest_cache", ".mypy_cache", "site-packages",
]);
const MAX_DEPTH = 6;
const MAX_VISITS = 4000;

export interface AppTree {
  /** Directory paths relative to the app root, e.g. "yoddha/doctype/trip". */
  dirs: string[];
  /** Markdown docs relative to the app root, e.g. "README.md". */
  docs: string[];
}

/** Scan one app folder for its directories + markdown docs. Returns empty on any failure. */
export async function listAppTree(appPath: string): Promise<AppTree> {
  const dirs: string[] = [];
  const docs: string[] = [];
  let visits = 0;

  const walk = async (abs: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || visits >= MAX_VISITS) return;
    let entries;
    try { entries = await readdir(abs, { withFileTypes: true }); } catch { return; }
    visits += entries.length;
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
      const full = join(abs, e.name);
      const rel = relative(appPath, full);
      if (e.isDirectory()) {
        dirs.push(rel);
        await walk(full, depth + 1);
      } else if (e.isFile() && /\.mdx?$/i.test(e.name)) {
        docs.push(rel);
      }
      if (visits >= MAX_VISITS) return;
    }
  };

  await walk(appPath, 0);
  dirs.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  docs.sort();
  return { dirs: dirs.slice(0, 400), docs: docs.slice(0, 200) };
}
