/**
 * Files the agent finds by a FIXED NAME — and only where they really are.
 *
 * >>> RESTRICTION: git stores symbolic links, so a cloned repository can commit
 * `CLAUDE.md -> ../../.ssh/id_ed25519`, or a `.phd` folder that is a link to somewhere else in the
 * home folder. Read through such a link and the target is sent to the dashboard; write through it
 * and a file outside the project is replaced (or its content lands in the working tree, ready to
 * be committed back to whoever planted the link). So every file the agent reads to SEND, or
 * REWRITES, by a fixed name — `CLAUDE.md`, `.claude/CLAUDE.md`, `.phd/SOP.md`, `.phd.json`, the
 * manifests the index reads by name, Claude Code's memory files and `settings.json` — is first
 * checked with `fileState()`:
 *   · a symbolic link (whatever it points to), or anything that is not a regular file, or a file
 *     whose real path is outside the folder it was looked up in, is "elsewhere";
 *   · "elsewhere" is treated as ABSENT for reading (not read, not sent) and is NEVER rewritten,
 *     replaced or deleted — the caller tells the person what to do by hand instead.
 * (The index walk never follows a link either: lib/index/walk.mjs.)
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const inside = (real, base) => real.startsWith(base.endsWith(path.sep) ? base : base + path.sep);

/**
 * @param {string} file   the path the agent would read or write
 * @param {string} base   the folder it must stay in (a project root, or Claude Code's folder)
 * @returns {"file" | "absent" | "elsewhere"}
 *   file      — a regular file, really inside `base`: read it, rewrite it
 *   absent    — nothing there, and a new file (with any missing folders) would land inside `base`
 *   elsewhere — a link, not a regular file, or outside `base`: treat as absent, never write it
 */
export function fileState(file, base) {
  let realBase;
  try { realBase = realpathSync(base); } catch { return "elsewhere"; }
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
      try { const real = realpathSync(dir); return real === realBase || inside(real, realBase) ? "absent" : "elsewhere"; }
      catch { return "elsewhere"; }
    }
  }
  if (!st.isFile()) return "elsewhere";          // lstat does not follow: a link is not a file
  try { return inside(realpathSync(file), realBase) ? "file" : "elsewhere"; }   // a linked FOLDER on the way out
  catch { return "elsewhere"; }
}

/** The text of `file` when it is a regular file inside `base`; null otherwise (absent, a link, outside). */
export function readOwnFile(file, base) {
  if (fileState(file, base) !== "file") return null;
  try { return readFileSync(file, "utf8"); } catch { return null; }
}
