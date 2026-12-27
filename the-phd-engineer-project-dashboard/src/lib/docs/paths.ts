import {
  CLAUDE_PATH_MESSAGE, CONFLICTS_DIR, DocError, LIMITS, isManagedClaudePath, pathKeyOf, scopeOf, type ScopeList,
} from "./contract";

/**
 * The docs path rules (SPEC §2.3) — the ONLY way a path from a request, an MCP call or a sync becomes
 * a docs path. Pure: no I/O, so the browser, the tests and every route use the same function.
 *
 * >>> RULE: every input is cleaned here first — `path`, `from`, `to`, `under` — before it reaches a
 * row id, an object key or a log line (SPEC §12.4).
 *
 * >>> RULE: the steps run in order and the FIRST failing step decides the code:
 *   1. a string; NFC; never trimmed (space at either end → bad_path)
 *   2. no `\`, no leading `/` or `~`, no `//`, no trailing `/` on a file, no `.`/`..` segment, not empty
 *   3. each segment: no control or invisible characters, none of < > : " | ? *, no trailing `.` or
 *      space, not a Windows device name, at most 120 characters
 *   4. at most 512 characters and 16 segments
 *   5. `.git`, `.phd`, `node_modules`, `.phd.json`, `.mcp.json`, `.env`, `.env.*` anywhere → reserved
 *   6. a `.claude` segment → only the kept shapes, for a scope (needs `opts.scopes`) → claude_path
 *   7. `_conflicts/` at the top level is an ordinary folder (and is exempt from step 6)
 */

export interface CleanPath {
  /** NFC display path, no leading or trailing `/` */
  path: string;
  /** `path` lower-cased — what uniqueness and the row id are computed from */
  pathKey: string;
  /** `path` split on `/` */
  segments: string[];
}

export interface DocPathOptions {
  /** the path names a folder: a single trailing `/` is accepted and dropped */
  folder?: boolean;
  /**
   * Pass the project's scopes when the path is a WRITE target (PUT, PATCH, upload, new folder, the
   * `to` of a move, a history restore). Leave it out to READ, list, delete or move FROM a path.
   *
   * >>> WHY reads skip step 6: a part that is removed keeps its `.claude` files — "they stay
   * readable, and they can still be moved out or deleted" (SPEC §3) — while new writes to them are
   * refused with claude_path until the part is confirmed again.
   */
  scopes?: ScopeList;
}

export type PathCode = "bad_path" | "reserved" | "claude_path";
export type DocPathCheck = ({ ok: true } & CleanPath) | { ok: false; code: PathCode; message: string };

/** Clean a docs path, or throw `DocError(400, code)`. */
export function cleanDocPath(input: unknown, opts: DocPathOptions = {}): CleanPath {
  const r = checkDocPath(input, opts);
  if (!r.ok) throw new DocError(400, r.code, r.message);
  return { path: r.path, pathKey: r.pathKey, segments: r.segments };
}

/** The same rules as `cleanDocPath`, as a value instead of a throw (forms, the tests). */
export function checkDocPath(input: unknown, opts: DocPathOptions = {}): DocPathCheck {
  const bad = (message: string): DocPathCheck => ({ ok: false, code: "bad_path", message });

  // ── 1. a string, NFC, never trimmed
  if (typeof input !== "string") return bad("Give the path as text, for example docs/guide.md.");
  // >>> WHY a raw-length check before NFC: normalising a megabyte of text costs time for a path
  // that can never be valid. NFC changes the length by a small factor, so 8 times the limit is safe.
  if (input.length > LIMITS.pathChars * 8) return bad(TOO_LONG);
  let p = input.normalize("NFC");
  if (p === "") return bad("Give a path, for example docs/guide.md.");
  if (/^\s|\s$/u.test(p)) return bad("A path cannot start or end with a space or a line break.");

  // ── 2. separators and dot segments
  if (p.includes("\\")) return bad("Use / between folders, not \\.");
  if (p.startsWith("/")) return bad("A path starts at the project root: leave out the leading /.");
  if (p.startsWith("~")) return bad("A path cannot start with ~.");
  if (p.includes("//")) return bad("A path cannot contain // (an empty folder name).");
  if (p.endsWith("/")) {
    if (!opts.folder) return bad("A file path cannot end with /.");
    p = p.slice(0, -1);
  }
  const segments = p.split("/");
  if (segments.some((s) => s === "." || s === "..")) return bad("A path cannot use . or .. as a folder name.");

  // ── 3. every segment
  for (const seg of segments) {
    const why = segmentProblem(seg);
    if (why) return bad(why);
  }

  // ── 4. overall size
  if (p.length > LIMITS.pathChars || segments.length > LIMITS.pathSegments) return bad(TOO_LONG);

  // ── 5. names that are never kept in the cloud
  const pathKey = pathKeyOf(p);
  const keys = pathKey.split("/");
  const reserved = keys.find(isReservedName);
  if (reserved !== undefined) {
    return {
      ok: false,
      code: "reserved",
      message: `"${reserved}" stays in the repository and is never kept in the cloud docs (.git, .phd, node_modules, .phd.json, .mcp.json and .env files are refused).`,
    };
  }

  // ── 6. the .claude shapes (write targets only); 7. _conflicts/ is exempt
  if (opts.scopes && keys[0] !== CONFLICTS_DIR && keys.includes(".claude")
    && !isManagedClaudePath(p, opts.scopes, opts.folder ? "folder" : "file")) {
    if (scopeOf(p, opts.scopes) === null) {
      const before = segments.slice(0, keys.indexOf(".claude")).join("/");
      return {
        ok: false,
        code: "claude_path",
        message: before
          ? `"${before}/" is not the project root or a confirmed sub-project, so a .claude folder there is not kept in the cloud. Confirm it as a sub-project first (dashboard: Overview, Sub-projects; or phd parts on a linked computer). ${CLAUDE_PATH_MESSAGE}`
          : CLAUDE_PATH_MESSAGE,
      };
    }
    return { ok: false, code: "claude_path", message: CLAUDE_PATH_MESSAGE };
  }

  return { ok: true, path: p, pathKey, segments };
}

const TOO_LONG = `A path can be at most ${LIMITS.pathChars} characters and ${LIMITS.pathSegments} folders deep, and each name at most ${LIMITS.segmentChars} characters.`;

/**
 * Invisible and format characters a name may not contain — on top of the control characters
 * SPEC §2.3 lists (inclusive code point ranges).
 *
 * >>> WHY (stricter than the spec, deliberately): a name is shown to people in the tree and to
 * Claude in tool output. Direction overrides (U+202E) make `evil\u202edm.exe` read as `exe.md`; zero-width
 * characters make `.g\u200cit` look like — and on a macOS HFS+ disk BE — `.git`; tag characters
 * (U+E0000…) carry hidden text to a model ("ASCII smuggling"); U+2028 splits a line in tool output.
 * The cost: a name cannot use a zero-width joiner, so Persian names with ZWNJ and joined emoji
 * sequences need another spelling.
 */
const INVISIBLE: readonly (readonly [number, number])[] = [
  [0x0080, 0x009f], // C1 control codes (incl. NEL)
  [0x00ad, 0x00ad], // soft hyphen
  [0x034f, 0x034f], // combining grapheme joiner
  [0x061c, 0x061c], // Arabic letter mark
  [0x115f, 0x1160], // Hangul fillers
  [0x17b4, 0x17b5], // Khmer invisible vowels
  [0x180b, 0x180f], // Mongolian free variation selectors, vowel separator
  [0x200b, 0x200f], // zero-width space, ZWNJ, ZWJ, LRM, RLM
  [0x2028, 0x2029], // line and paragraph separators
  [0x202a, 0x202e], // bidi embeddings and overrides
  [0x2060, 0x206f], // word joiner, invisible operators, bidi isolates
  [0x3164, 0x3164], // Hangul filler
  [0xfeff, 0xfeff], // byte-order mark / zero-width no-break space
  [0xffa0, 0xffa0], // halfwidth Hangul filler
  [0xfff9, 0xfffb], // interlinear annotation marks
  [0xe0000, 0xe007f], // tag characters
];

export const isInvisible = (cp: number): boolean => INVISIBLE.some(([lo, hi]) => cp >= lo && cp <= hi);

const FORBIDDEN = new Set(["<", ">", ":", '"', "|", "?", "*"]);
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Why one segment is refused (step 3), or null. */
function segmentProblem(seg: string): string | null {
  if (seg.length > LIMITS.segmentChars) return TOO_LONG;
  for (const ch of seg) {
    const cp = ch.codePointAt(0) ?? 0;
    // >>> RESTRICTION: these messages never echo the segment — it holds a character that would
    // garble a log line or the screen.
    if (cp <= 0x1f || cp === 0x7f) return "Names cannot contain control characters (tabs, line breaks and the like).";
    if (cp >= 0xd800 && cp <= 0xdfff) return "Names must be valid text (this one holds a broken character).";
    if (isInvisible(cp)) {
      return "Names cannot contain invisible characters (zero-width spaces and joiners, direction marks, soft hyphens and the like).";
    }
    if (FORBIDDEN.has(ch)) return 'Names cannot contain any of < > : " | ? *';
  }
  if (/[. ]$/.test(seg)) return `"${seg}" cannot end with a dot or a space.`;
  if (WINDOWS_DEVICE.test(seg)) return `"${seg}" is a name Windows keeps for devices (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9), with or without an extension.`;
  return null;
}

/** Step 5, on one lower-cased segment. */
function isReservedName(key: string): boolean {
  return key === ".git" || key === ".phd" || key === "node_modules"
    || key === ".phd.json" || key === ".mcp.json"
    || key === ".env" || key.startsWith(".env.");
}

/** The folder holding a clean path ("" at the top level). */
export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** Every ancestor folder of a clean path, outermost first: `a/b/c.md` → `["a", "a/b"]`. */
export function ancestorsOf(path: string): string[] {
  const segs = path.split("/");
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join("/"));
  return out;
}

/** Is `path` the folder `folder` or inside it? Case-insensitive; `""` holds everything. */
export function isWithin(path: string, folder: string): boolean {
  const p = pathKeyOf(path);
  const f = pathKeyOf(folder);
  return f === "" || p === f || p.startsWith(f + "/");
}
