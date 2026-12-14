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
 *     AGENTS.md`, a very common layout) — or a file reached through a linked FOLDER that stays
 *     inside (`.claude -> config/claude`) — is "link", but only when that file is part of the
 *     checkout's REPOSITORY (see `followable`): then it exposes nothing that is not in the checkout
 *     already, so it may be READ and sent. It is NEVER written through (that would replace the link
 *     with a plain file, or change the file it points to behind the person's back);
 *   · a link out of the project, a dangling link, a folder, a FIFO or anything else that is not a
 *     regular file, a file reached through a linked folder that leads out, or a link to a file in
 *     the checkout that is not part of the repository (a git-ignored `.env`, `.git/config`), is "elsewhere":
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
import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { gitEnv, SAFE_CONFIG } from "./git.mjs";

const inside = (real, base) => real.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/**
 * Is `real` (a regular file inside `realBase`) in the index of the CHECKOUT's repository — committed
 * or staged, not merely lying in the work tree?
 * >>> Asked in `realBase` — never in the target's own folder: a git-ignored folder inside the checkout
 * can be a separate repository of the person's (`private/.git`), and that one would say "tracked".
 * A file inside a submodule is not in the checkout's index either, so it is not followed.
 */
function tracked(real, realBase) {
  try {
    // --literal-pathspecs: the file name is the target's, so `*` or `:(…)` in it is a name, not a pattern
    const rel = path.relative(realBase, real).split(path.sep).join("/");
    const out = execFileSync("git", [...SAFE_CONFIG, "--literal-pathspecs", "ls-files", "-z", "--", rel], {
      cwd: realBase, env: gitEnv(), timeout: 5000, maxBuffer: 1 << 20, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    });
    return out.length > 0;
  } catch { return false; }   // not a repository, no git, an error: not followed
}

/**
 * Why a link to a regular file INSIDE the checkout — a link at the file, or a linked folder on the
 * way to it — may not be read (null: it may).
 * >>> RESTRICTION: a checkout holds files that are not part of the repository — a git-ignored
 * `.env`, `.git/config` with a token in its remote URL. A repository that commits `CLAUDE.md -> .env`
 * or `requirements.txt -> .env` would otherwise have the Stop hook upload every teammate's local
 * secrets. So a link is followed only to a file that is
 *   · not inside a `.git` folder,
 *   · the same kind as the name the agent asked for (`CLAUDE.md` → a `.md` file, `requirements.txt`
 *     → a `.txt` file, `Gemfile` → a file named `Gemfile`), and
 *   · tracked by git (its content is in the repository already; a folder that is not a git
 *     repository follows no link).
 * @returns {null | "into-git" | "other-kind" | "untracked"}
 */
function followable(file, real, realBase) {
  if (path.relative(realBase, real).split(path.sep).some((part) => part.toLowerCase() === ".git")) return "into-git";
  const ext = path.extname(file).toLowerCase();
  if (ext ? path.extname(real).toLowerCase() !== ext : path.basename(real) !== path.basename(file)) return "other-kind";
  return tracked(real, realBase) ? null : "untracked";
}

/** Where `p` (a path under `base`) would really be if no link were on the way: the same relative path under the real `base`. */
const lexical = (p, base, realBase) => path.join(realBase, path.relative(path.resolve(base), path.resolve(p)));

/** `fileState` plus the real path it checked — the one a read must use. */
function inspect(file, base) {
  const realBase = realOrNull(base);
  if (!realBase) return { state: "elsewhere", real: null };
  let st;
  try { st = lstatSync(file); }
  catch (e) {
    if (e?.code !== "ENOENT") return { state: "elsewhere", real: null };
    // Nothing there yet: the nearest folder that does exist decides where a new file would land.
    // A link on the way (even a dangling one, even one that stays inside) is "elsewhere", like a
    // link at the file itself: a new file is never written through a link.
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      let d;
      try { d = lstatSync(dir); } catch (err) { if (err?.code !== "ENOENT" || path.dirname(dir) === dir) return { state: "elsewhere", real: null }; continue; }
      if (!d.isDirectory()) return { state: "elsewhere", real: null };
      const real = realOrNull(dir);
      return { state: real && real === lexical(dir, base, realBase) && (real === realBase || inside(real, realBase)) ? "absent" : "elsewhere", real: null };
    }
  }
  const real = realOrNull(file);
  if (!real || !inside(real, realBase)) return { state: "elsewhere", real };    // a link out, a dangling link, a linked FOLDER on the way out
  // >>> RESTRICTION: a link at the file OR a linked folder anywhere on the way (`.claude -> local`,
  // `.phd -> docs`, a skill folder link) — whenever the real path is not the path asked for — gets
  // the link rule: read only to a file of the repository (`followable`), and never written through.
  if (real !== lexical(file, base, realBase)) {
    let target = null;
    try { target = statSync(real); } catch { /* vanished */ }
    return { state: target?.isFile() && followable(file, real, realBase) === null ? "link" : "elsewhere", real };
  }
  return { state: st.isFile() ? "file" : "elsewhere", real };                   // a folder, a FIFO, a socket, a device
}

/**
 * The text of the regular file at `real`, or null. It is opened with O_NOFOLLOW and O_NONBLOCK and
 * checked AFTER opening: if the file was replaced by a link since it was checked, the open fails;
 * if by a FIFO, the open does not block and the check refuses it.
 * @param {{ follow?: boolean }} [o]  follow a link at the end of the path (for a path not resolved yet)
 */
export function readRegular(real, { follow = false } = {}) {
  let fd;
  try {
    fd = openSync(real, constants.O_RDONLY | (follow ? 0 : constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null;
  } catch { return null; } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
}

/**
 * @param {string} file   the path the agent would read or write
 * @param {string} base   the folder it must stay in (a project root)
 * @returns {"file" | "link" | "absent" | "elsewhere"}
 *   file      — a regular file, not a link, really inside `base`: read it, rewrite it
 *   link      — a symbolic link (or a path through a linked folder) to a regular file really
 *               inside `base` that the checkout's repository tracks (see `followable`): read it,
 *               never write it
 *   absent    — nothing there, and a new file (with any missing folders) would land inside `base`
 *               with no link on the way
 *   elsewhere — a link out of `base` or to nothing, a link to a file that is not the
 *               repository's, not a regular file, or outside `base`: treat as absent, never write it
 */
export function fileState(file, base) {
  return inspect(file, base).state;
}

/** "file" and "link" may be read; nothing else. */
export const canRead = (state) => state === "file" || state === "link";

/**
 * The text of `file` when it is a regular file inside `base`, or a link `fileState` calls "link"; null otherwise.
 * >>> The file is read at the real path that was checked — resolved once, not again — and opened so
 * that a link or a FIFO put there since is refused (`readRegular`). Only a process already running
 * on this machine could swap a folder on that path in between.
 */
export function readOwnFile(file, base) {
  const { state, real } = inspect(file, base);
  return canRead(state) && real ? readRegular(real) : null;
}

/**
 * What `file` really is, in words for a message — for a path `fileState` did not call "file" or
 * "absent". Never says "symbolic link" about a folder or a pipe.
 */
export function whyNot(file, base, where = "the project") {
  const realBase = realOrNull(base);
  let st;
  try { st = lstatSync(file); } catch {
    // nothing there: which folder on the way is a link, and does it stay inside?
    for (let dir = path.dirname(file); path.dirname(dir) !== dir; dir = path.dirname(dir)) {
      if (!existsSync(dir) && !isLink(dir)) continue;
      if (!isLink(dir) && !isDir(dir)) return `is inside ${path.basename(dir)}, which is not a folder`;
      const real = realOrNull(dir);
      return real && realBase && (real === realBase || inside(real, realBase))
        ? "is inside a folder that is a symbolic link (phd never writes through a link)"
        : `is inside a folder that is a symbolic link leading out of ${where}`;
    }
    return `is inside a folder that is a symbolic link leading out of ${where}`;
  }
  if (st.isSymbolicLink()) {
    const real = realOrNull(file);
    if (!real) return "is a symbolic link that leads nowhere";
    let target = null;
    try { target = statSync(real); } catch { /* vanished */ }
    if (!target?.isFile()) return "is a symbolic link to something that is not a regular file";
    if (!realBase || !inside(real, realBase)) return `is a symbolic link to a file outside ${where}`;
    const no = followable(file, real, realBase);
    const ext = path.extname(file);
    return no === "into-git" ? "is a symbolic link into a .git folder"
      : no === "other-kind" ? `is a symbolic link to a file that is not ${ext ? `a ${ext} file` : `named ${path.basename(file)}`}`
        : no === "untracked" ? "is a symbolic link to a file git does not track (not part of the repository)"
          : "is a symbolic link";
  }
  if (st.isDirectory()) return "is a folder, not a file";
  if (!st.isFile()) return "is not a regular file (a pipe, socket or device)";
  // a regular file reached through a linked folder
  const real = realOrNull(file);
  if (!real || !realBase || !inside(real, realBase)) return `is inside a folder that is a symbolic link leading out of ${where}`;
  const no = followable(file, real, realBase);
  return no === "into-git" ? "is inside a folder that is a symbolic link into a .git folder"
    : no === "untracked" ? "is inside a folder that is a symbolic link, to a file git does not track (not part of the repository)"
      : "is inside a folder that is a symbolic link (phd reads it, but never writes through a link)";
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
  return f.state === "file" ? readRegular(f.real) : null;
}
