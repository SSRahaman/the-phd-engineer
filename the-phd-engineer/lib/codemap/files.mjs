/**
 * The file list of a scope (§8.3), and the one way the code map reads a file's bytes.
 *
 * In a git work tree: `git ls-files -co --exclude-standard` (tracked + untracked, not ignored:
 * git's own `.gitignore` rules, nested files included). Outside git: a walk with the index walk's
 * rules (`IGNORE`, depth 12, links never followed) plus the root `.gitignore`. Then always:
 * `.phdignore`, the `IGNORE` folders, never-read secret files (§15.2), links, anything that is not
 * a regular file, extensions §4.1 does not map, `.phd/`, and paths §1 refuses. Markdown goes to the
 * doc table only. At most 30,000 files, kept in §8.3 order (sources, tests, vendored/generated).
 *
 * >>> RESTRICTION (§15.5): every entry is `lstat`ed and only a regular file is kept, so a link out
 * of the repository, a FIFO or a socket is never opened; `readBytes` opens with O_NOFOLLOW and
 * O_NONBLOCK and checks the opened file again (it may have been swapped since the listing). That
 * is `lib/safeFiles.mjs` `readRegular`'s technique; it is repeated here because the map needs the
 * bytes (a blob id is over bytes, not decoded text) and a size cap checked on the open file.
 * >>> RULE: a path that §1 would refuse (control or hidden characters, a backslash, `..`) is
 * dropped here, so no hostile file name reaches a record, an object or a hook.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { IGNORE } from "../index/walk.mjs";
import { LIMITS, isNeverRead, validPath } from "./engine/index.mjs";
import { compileIgnore, NO_IGNORE } from "./ignore.mjs";
import { isContextFile, keepClass, langOf } from "./langs.mjs";
import { lsFiles } from "./git.mjs";

const MAX_DEPTH = 12;          // walk.mjs's MAX_DEPTH (module-private there)
const MAX_WALK_ENTRIES = 200_000;  // walk.mjs's MAX_FILES: a walk of a huge tree stays bounded
const MAX_IGNORE_BYTES = 256 * 1024;

/**
 * The bytes of the regular file at `abs`, or null: not a regular file, a link at the end of the
 * path, larger than `max` bytes, or unreadable.
 * @param {string} abs
 * @param {number} [max]
 * @returns {Buffer | null}
 */
export function readBytes(abs, max = LIMITS.MAX_PARSE_SIZE) {
  let fd;
  try {
    fd = openSync(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return off === st.size ? buf : buf.subarray(0, off);
  } catch { return null; } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
}

/** The git-style blob id of `bytes` (§2.1 `b`): sha1("blob " + size + "\0" + bytes). */
export function blobId(bytes) {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** A small text file at the scope root (`.phdignore`, `.gitignore`), regular files only. */
function rootText(root, name) {
  const b = readBytes(path.join(root, name), MAX_IGNORE_BYTES);
  return b ? b.toString("utf8") : "";
}

/** Is any segment of `rel` a folder the walk never enters, or the clouddocs `.phd/` folder? */
const inIgnoredFolder = (rel) => {
  const segs = rel.split("/");
  segs.pop();
  return segs.some((s) => IGNORE.has(s)) || segs[0] === ".phd";
};

/** The walk outside git: names only, links never followed, depth 12, bounded. */
async function walk(root, ignore) {
  const out = [];
  let entries = 0;
  const visit = async (abs, rel, depth) => {
    if (depth > MAX_DEPTH || entries > MAX_WALK_ENTRIES) return;
    let list;
    try { list = await readdir(abs, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of list) {
      if (++entries > MAX_WALK_ENTRIES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (IGNORE.has(e.name) || ignore.ignores(r, true)) continue;
        await visit(path.join(abs, e.name), r, depth + 1);
      } else if (e.isFile() && !ignore.ignores(r, false)) out.push(r);
    }
  };
  await visit(root, "", 0);
  return out;
}

/**
 * @typedef {{ rel: string, abs: string, lang: string, size: number, mtimeMs: number }} Listed
 */

/**
 * List a scope's files.
 * @param {string} root the scope root (absolute)
 * @param {{ git?: boolean, timeoutMs?: number, maxFiles?: number }} [o]
 *   `git`: the root is in a git work tree (the caller already asked)
 * @returns {Promise<{ files: Listed[], docs: Listed[], context: Listed[], skipped: number, over: string[], dropped: number, viaGit: boolean, gone: string[] }>}
 *   `files` are mapped files; `docs` the `.md` files (doc table); `context` the manifests the
 *   resolver reads; `skipped` files over the cap (§8.3, `stats.skipped`) and `over` their paths
 *   (kept as they were, never deleted: "skipped ≠ deleted"); `gone` listed paths that
 *   are missing or not a regular file (a tracked file deleted in the work tree, one replaced by a
 *   link or a folder): treated as deleted, never read.
 */
export async function listFiles(root, { git = true, timeoutMs, maxFiles = LIMITS.MAX_FILES } = {}) {
  const phdignore = compileIgnore(rootText(root, ".phdignore"));
  let names = null;
  let viaGit = false;
  if (git) {
    names = await lsFiles(root, timeoutMs);
    viaGit = names !== null;
  }
  if (!names) names = await walk(root, compileIgnore(rootText(root, ".gitignore")) || NO_IGNORE);

  const files = [], docs = [], context = [], gone = [];
  let dropped = 0;
  for (const rel of names) {
    if (!validPath(rel)) { dropped++; continue; }
    if (inIgnoredFolder(rel) || phdignore.ignores(rel) || isNeverRead(rel)) continue;
    const lang = langOf(rel);
    const ctx = !lang && isContextFile(rel);
    if (!lang && !ctx) continue;
    const abs = path.join(root, ...rel.split("/"));
    let st;
    try { st = lstatSync(abs); } catch { gone.push(rel); continue; }
    if (!st.isFile()) { gone.push(rel); continue; }   // a link, a folder, a FIFO, a socket
    const item = { rel, abs, lang: lang || "context", size: st.size, mtimeMs: st.mtimeMs };
    if (ctx) context.push(item);
    else if (lang === "doc") docs.push(item);
    else files.push(item);
  }
  const byPath = (a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
  files.sort((a, b) => keepClass(a.rel) - keepClass(b.rel) || byPath(a, b));
  const over = files.slice(maxFiles).map((f) => f.rel);
  const kept = files.slice(0, maxFiles).sort(byPath);
  return { files: kept, docs: docs.sort(byPath).slice(0, LIMITS.MAX_DOCS), context: context.sort(byPath), skipped: over.length, over, dropped, viaGit, gone };
}
