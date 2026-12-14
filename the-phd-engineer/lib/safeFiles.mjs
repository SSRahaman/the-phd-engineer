/**
 * Files the agent finds by a FIXED NAME — and only where they really are.
 *
 * >>> RESTRICTION: git stores symbolic links, so a cloned repository can commit
 * `CLAUDE.md -> ../../.ssh/id_ed25519`, or a `.phd` folder that is a link to somewhere else in the
 * home folder. Read through such a link and the target is sent to the dashboard; write through it
 * and a file outside the project is replaced (or its content lands in the working tree, ready to
 * be committed back to whoever planted the link). So every file in a PROJECT that the agent reads
 * to SEND, or REWRITES, by a fixed name — `CLAUDE.md`, `.claude/CLAUDE.md`, `.phd/SOP.md`,
 * `.phd.json`, the manifests the index reads by name — is first checked with `fileState()`:
 *   · a regular file really inside the project is "file": read it, rewrite it;
 *   · a symbolic link whose real path is a regular file inside the project (`CLAUDE.md ->
 *     AGENTS.md`, a very common layout) is "link": it exposes nothing that is not in the checkout
 *     already, so it may be READ and sent — but it is NEVER written through (that would replace
 *     the link with a plain file, or change the file it points to behind the person's back);
 *   · a link out of the project, a dangling link, a folder, a FIFO or anything else that is not a
 *     regular file, or a file reached through a linked folder that leads out, is "elsewhere":
 *     treated as ABSENT for reading and NEVER rewritten, replaced or deleted. The caller tells the
 *     person what to do by hand instead, in words that say what the path really is (`whyNot`).
 *
 * >>> The person's OWN files (Claude Code's `settings.json`, `~/.claude/CLAUDE.md`, the auto-memory
 * under `~/.claude/projects`) follow `ownFile()` instead: a repository cannot put a file there, so
 * a link in them was made by the person (GNU stow, chezmoi, a folder moved to another disk) and is
 * followed — to a regular file inside the folders the caller names (their home folder, Claude
 * Code's folder), never further.
 * (The index walk never follows a link either: lib/index/walk.mjs.)
 */
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const inside = (real, base) => real.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };

/**
 * @param {string} file   the path the agent would read or write
 * @param {string} base   the folder it must stay in (a project root)
 * @returns {"file" | "link" | "absent" | "elsewhere"}
 *   file      — a regular file, not a link, really inside `base`: read it, rewrite it
 *   link      — a symbolic link to a regular file really inside `base`: read it, never write it
 *   absent    — nothing there, and a new file (with any missing folders) would land inside `base`
 *   elsewhere — a link out of `base` or to nothing, not a regular file, or outside `base`:
 *               treat as absent, never write it
 */
export function fileState(file, base) {
  const realBase = realOrNull(base);
  if (!realBase) return "elsewhere";
  let st;
  try { st = lstatSync(file); }
  catch (e) {
    if (e?.code !== "ENOENT") return "elsewhere";
    // Nothing there yet: the nearest folder that does exist decides where a new file would land.
    // A link on the way (even a dangling one) is "elsewhere", like a link at the file itself.
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      let d;
      try { d = lstatSync(dir); } catch (err) { if (err?.code !== "ENOENT" || path.dirname(dir) === dir) return "elsewhere"; continue; }
      if (!d.isDirectory()) return "elsewhere";
      const real = realOrNull(dir);
      return real && (real === realBase || inside(real, realBase)) ? "absent" : "elsewhere";
    }
  }
  const real = realOrNull(file);
  if (!real || !inside(real, realBase)) return "elsewhere";    // a link out, a dangling link, a linked FOLDER on the way out
  if (st.isSymbolicLink()) {
    try { return statSync(real).isFile() ? "link" : "elsewhere"; } catch { return "elsewhere"; }
  }
  return st.isFile() ? "file" : "elsewhere";                   // a folder, a FIFO, a socket, a device
}

/** "file" and "link" may be read; nothing else. */
export const canRead = (state) => state === "file" || state === "link";

/**
 * The text of `file` when it is a regular file inside `base`, or a link to one; null otherwise.
 * >>> A link is read at the real path that was checked, so it cannot be swapped between the check and the read.
 */
export function readOwnFile(file, base) {
  const state = fileState(file, base);
  if (!canRead(state)) return null;
  try { return readFileSync(state === "link" ? realpathSync(file) : file, "utf8"); } catch { return null; }
}

/**
 * What `file` really is, in words for a message — for a path `fileState` did not call "file" or
 * "absent". Never says "symbolic link" about a folder or a pipe.
 */
export function whyNot(file, base, where = "the project") {
  let st;
  try { st = lstatSync(file); } catch { return `is inside a folder that is a symbolic link leading out of ${where}`; }
  if (st.isSymbolicLink()) {
    const real = realOrNull(file);
    if (!real) return "is a symbolic link that leads nowhere";
    let target = null;
    try { target = statSync(real); } catch { /* vanished */ }
    if (!target?.isFile()) return "is a symbolic link to something that is not a regular file";
    const realBase = realOrNull(base);
    return realBase && inside(real, realBase) ? "is a symbolic link" : `is a symbolic link to a file outside ${where}`;
  }
  if (st.isDirectory()) return "is a folder, not a file";
  if (!st.isFile()) return "is not a regular file (a pipe, socket or device)";
  return `is inside a folder that is a symbolic link leading out of ${where}`;
}

/**
 * One of the person's own files (see the header). A link is followed — to a regular file whose
 * real path is inside one of `roots` — and `real` is where to read and write.
 * @param {string} file
 * @param {string[]} roots   folders the file may really live in (e.g. the home folder, Claude Code's folder)
 * @returns {{ state: "file" | "absent" | "elsewhere", real: string | null, linked: boolean, why?: string }}
 */
export function ownFile(file, roots) {
  let st;
  try { st = lstatSync(file); }
  catch (e) { return e?.code === "ENOENT" ? { state: "absent", real: null, linked: false } : { state: "elsewhere", real: null, linked: false, why: "cannot be read" }; }
  const linked = st.isSymbolicLink();
  const real = realOrNull(file);
  if (!real) return { state: "elsewhere", real: null, linked, why: "is a symbolic link that leads nowhere" };
  let target = null;
  try { target = statSync(real); } catch { /* vanished */ }
  if (!target?.isFile()) return { state: "elsewhere", real, linked, why: linked ? "is a symbolic link to something that is not a regular file" : target?.isDirectory() ? "is a folder, not a file" : "is not a regular file" };
  const allowed = roots.map(realOrNull).filter(Boolean);
  if (!allowed.some((r) => inside(real, r))) return { state: "elsewhere", real, linked, why: `leads to ${real}, which is outside your home folder` };
  return { state: "file", real, linked };
}

/** The text of one of the person's own files (`ownFile`), or null. */
export function readOwn(file, roots) {
  const f = ownFile(file, roots);
  if (f.state !== "file") return null;
  try { return readFileSync(f.real, "utf8"); } catch { return null; }
}
