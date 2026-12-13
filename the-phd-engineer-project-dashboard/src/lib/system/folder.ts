import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, stat, access } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const run = promisify(execFile);

/*
  Resolving a REAL folder path for a project.

  >>> WHY the server does this: a browser deliberately cannot tell a page where a file
  or folder lives on disk — a drop or a file input yields names and relative paths only.
  That's a security boundary, not a gap to hack around. But this dashboard's server runs
  on the SAME machine as the user, so it can answer the question honestly: open the OS's
  own folder chooser, or search the usual places for the folder that was dropped.

  Two paths, both keeping the typed field as the fallback (never remove it — a remote or
  headless install has neither a dialog nor the same filesystem):
    · pickFolder()    — the platform's native "choose folder" dialog
    · resolveFolder() — match a DROPPED folder name (+ a couple of its files) against
                        likely roots, so a drag lands on the right absolute path
*/

/** Open the OS folder chooser on the machine running the server. */
export async function pickFolder(): Promise<{ path: string | null; reason?: string }> {
  try {
    if (process.platform === "darwin") {
      const script = 'try\nPOSIX path of (choose folder with prompt "Choose your project folder")\non error number -128\nreturn ""\nend try';
      const { stdout } = await run("osascript", ["-e", script], { timeout: 120_000 });
      const p = stdout.trim().replace(/\/$/, "");
      return { path: p || null };           // empty = the user cancelled
    }
    if (process.platform === "linux") {
      const { stdout } = await run("zenity", ["--file-selection", "--directory", "--title=Choose your project folder"], { timeout: 120_000 });
      return { path: stdout.trim() || null };
    }
    if (process.platform === "win32") {
      const ps = `Add-Type -AssemblyName System.Windows.Forms;$d=New-Object System.Windows.Forms.FolderBrowserDialog;if($d.ShowDialog() -eq 'OK'){$d.SelectedPath}`;
      const { stdout } = await run("powershell", ["-NoProfile", "-Command", ps], { timeout: 120_000 });
      return { path: stdout.trim() || null };
    }
    return { path: null, reason: `no folder dialog on ${process.platform}` };
  } catch (e) {
    // zenity missing, dialog cancelled, sandboxed — all mean "type it instead"
    return { path: null, reason: (e as Error).message.split("\n")[0] };
  }
}

/** Open the OS FILE chooser (for picking a backup archive to restore from). */
export async function pickFile(): Promise<{ path: string | null; reason?: string }> {
  try {
    if (process.platform === "darwin") {
      const script = 'try\nPOSIX path of (choose file with prompt "Choose the backup file")\non error number -128\nreturn ""\nend try';
      const { stdout } = await run("osascript", ["-e", script], { timeout: 120_000 });
      return { path: stdout.trim() || null };       // empty = the user cancelled
    }
    if (process.platform === "linux") {
      const { stdout } = await run("zenity", ["--file-selection", "--title=Choose the backup file"], { timeout: 120_000 });
      return { path: stdout.trim() || null };
    }
    if (process.platform === "win32") {
      const ps = `Add-Type -AssemblyName System.Windows.Forms;$d=New-Object System.Windows.Forms.OpenFileDialog;if($d.ShowDialog() -eq 'OK'){$d.FileName}`;
      const { stdout } = await run("powershell", ["-NoProfile", "-Command", ps], { timeout: 120_000 });
      return { path: stdout.trim() || null };
    }
    return { path: null, reason: `no file dialog on ${process.platform}` };
  } catch (e) {
    return { path: null, reason: (e as Error).message.split("\n")[0] };
  }
}

/**
 * Find the absolute path of a DROPPED file (a backup archive to restore from).
 *
 * Same security boundary as a dropped folder: the browser only gives us the file's NAME
 * and SIZE, never its path. But the server is on this machine, so it can look. A backup
 * lives in very predictable spots, so we check those FIRST (the caller passes `hintDirs`:
 * the site's own `private/backups` and any offsite folder), then Downloads/Desktop/Docs,
 * and only then fall back to a bounded search. `size` disambiguates same-named files.
 */
export async function resolveFile(name: string, opts: { size?: number; hintDirs?: string[] } = {}): Promise<{ matches: string[]; searched: number }> {
  const clean = name.trim().replace(/[/\\]/g, "");
  if (!clean) return { matches: [], searched: 0 };
  const home = homedir();
  const found: string[] = [];
  const seen = new Set<string>();
  const sizeOk = async (p: string) => {
    if (opts.size == null) return true;
    try { return (await stat(p)).size === opts.size; } catch { return false; }
  };
  const consider = async (p: string) => {
    if (seen.has(p)) return; seen.add(p);
    if ((await isFile(p)) && (await sizeOk(p))) found.push(p);
  };

  // 1) The obvious spots first — caller hints (site backups + offsite), then the usual download dirs.
  const direct = [...(opts.hintDirs ?? []), join(home, "Downloads"), join(home, "Desktop"), join(home, "Documents"), home];
  for (const d of direct) if (d && d.trim()) await consider(join(d, clean));
  if (found.length) { found.sort((a, b) => a.length - b.length); return { matches: found, searched: direct.length }; }

  // 2) Bounded breadth-first search for the file, in case it sits in a nested backups/ folder.
  const SKIP = new Set(["node_modules", "Library", "Applications", ".git", ".Trash", "venv",
    ".venv", "dist", "build", "__pycache__", ".next", ".cache", "Pictures", "Music", "Movies"]);
  const MAX_DEPTH = 4, MAX_VISITS = 4000;
  let searched = 0;
  const visited = new Set<string>();
  let frontier = (await Promise.all([...searchRoots(), ...(opts.hintDirs ?? [])].map(async (r) => ((await isDir(r)) ? r : null)))).filter(Boolean) as string[];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length && searched < MAX_VISITS; depth++) {
    const next: string[] = [];
    for (const dir of frontier) {
      if (visited.has(dir) || searched >= MAX_VISITS) continue;
      visited.add(dir);
      let dirents;
      try { dirents = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      searched += dirents.length;
      for (const de of dirents) {
        if (de.isFile() && de.name === clean) await consider(join(dir, de.name));
        else if (de.isDirectory() && !de.name.startsWith(".") && !SKIP.has(de.name)) next.push(join(dir, de.name));
      }
    }
    if (found.length) break; // shallowest wins
    frontier = next;
  }
  found.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  return { matches: found, searched };
}

/** Does this path exist and is it a FILE? (validating a typed backup-file path) */
export async function checkFile(path: string): Promise<{ ok: boolean; reason?: string }> {
  if (!path.trim()) return { ok: false, reason: "empty" };
  if (!(await exists(path))) return { ok: false, reason: "that path doesn't exist on this machine" };
  if (!(await isFile(path))) return { ok: false, reason: "that's a folder, not a file" };
  return { ok: true };
}

/** Where a project folder plausibly lives — searched breadth-first, shallow. */
function searchRoots(): string[] {
  const home = homedir();
  return [
    home,
    join(home, "Desktop"), join(home, "Documents"), join(home, "Developer"),
    join(home, "Projects"), join(home, "dev"), join(home, "code"), join(home, "src"),
    join(home, "repos"), join(home, "workspace"), join(home, "git"),
  ];
}

const isDir = async (p: string) => { try { return (await stat(p)).isDirectory(); } catch { return false; } };
const isFile = async (p: string) => { try { return (await stat(p)).isFile(); } catch { return false; } };
const exists = async (p: string) => { try { await access(p); return true; } catch { return false; } };

/**
 * Find the absolute path of a DROPPED folder.
 *
 * The browser hands us the folder's name and the relative paths of a few files inside
 * it. We look for a directory of that name under the usual roots and confirm it by
 * checking those files are actually there — so "src" or "docs" can't match the wrong
 * one. Candidates are returned best-first; ambiguity is surfaced, never guessed at.
 */
export async function resolveFolder(name: string, sampleEntries: string[] = []): Promise<{ matches: string[]; searched: number }> {
  const clean = name.trim().replace(/[/\\]/g, "");
  if (!clean) return { matches: [], searched: 0 };

  /* A bounded breadth-first walk of the user's own folders.
     >>> Depth matters: projects nest more than you'd guess (this repo sits three levels
     under ~/Desktop), so a one- or two-level probe silently finds nothing. BFS to
     MAX_DEPTH with a visit budget keeps it thorough but quick, and skipping the heavy
     directories below is what stops it wandering into node_modules or ~/Library. */
  const SKIP = new Set(["node_modules", "Library", "Applications", ".git", ".Trash", "venv",
    ".venv", "dist", "build", "__pycache__", ".next", ".cache", "Pictures", "Music", "Movies"]);
  const MAX_DEPTH = 4;
  const MAX_VISITS = 4000;

  const found: string[] = [];
  const seen = new Set<string>();
  let searched = 0;

  const confirm = async (dir: string) => {
    // a name alone is not enough — "src" or "docs" would match the wrong folder
    if (sampleEntries.length === 0) return true;
    const hits = await Promise.all(sampleEntries.slice(0, 5).map((rel) => exists(join(dir, rel))));
    return hits.some(Boolean);
  };

  let frontier = (await Promise.all(searchRoots().map(async (r) => ((await isDir(r)) ? r : null)))).filter(Boolean) as string[];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length && searched < MAX_VISITS; depth++) {
    const next: string[] = [];
    for (const dir of frontier) {
      if (seen.has(dir) || searched >= MAX_VISITS) continue;
      seen.add(dir);
      let kids: string[];
      try { kids = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith(".") && !SKIP.has(d.name)).map((d) => d.name); }
      catch { continue; }
      searched += kids.length;
      for (const kid of kids) {
        const full = join(dir, kid);
        if (kid === clean && await confirm(full)) found.push(full);
        else next.push(full);
      }
    }
    if (found.length) break; // shallowest wins — stop as soon as a depth yields matches
    frontier = next;
  }

  found.sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  return { matches: found, searched };
}

/** Does this path exist and is it a directory? (validating a typed path) */
export async function checkFolder(path: string): Promise<{ ok: boolean; reason?: string; empty?: boolean }> {
  if (!path.trim()) return { ok: false, reason: "empty" };
  if (!(await exists(path))) return { ok: false, reason: "that path doesn't exist on this machine" };
  if (!(await isDir(path))) return { ok: false, reason: "that's a file, not a folder" };
  // Report emptiness so the create flow can offer to BOOTSTRAP a fresh Frappe bench into an
  // empty folder, vs. ADD an existing project when the folder already has code. Dotfiles
  // (.DS_Store, .git) don't count as content for this purpose.
  let empty = false;
  try {
    const entries = (await readdir(path)).filter((n) => n !== ".DS_Store" && n !== ".git" && n !== ".gitkeep");
    empty = entries.length === 0;
  } catch { /* unreadable → treat as not-empty (safer: don't offer to write into it) */ }
  return { ok: true, empty };
}
