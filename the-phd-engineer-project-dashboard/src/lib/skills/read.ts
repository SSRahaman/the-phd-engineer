import "server-only";
import type { Readable } from "node:stream";
import { getObjectStore } from "../store";
import { loadManifest, readBlob } from "./blobs";
import {
  checkSkillPath, diffFiles, isTextPath, SKILL_LIMITS, skillBlobKey, skillError,
  type SkillDiff, type SkillFile, type SkillManifestResponse, type SkillSearchResult, type SkillTextRead,
} from "./contract";
import { resolveVersion, type Viewer } from "./service";
import { ZipWriter } from "./zip";
import { deflateRaw } from "./zipNode";

/**
 * Reading a skill (design §5): the file list, one file's bytes, part of a text file, a search,
 * what changed between two versions, and the whole skill as one .zip.
 *
 * >>> RULE: every function here starts at `resolveVersion`, so the visibility rule is decided in
 * ONE place: a read-only caller gets the published version and nothing else.
 *
 * >>> WHY reads are bounded (lines, characters, bytes scanned): these answers go into a model's
 * context. A skill may hold a 300 MB data file; Claude reads the 400 lines it needs, by line
 * number or byte offset, and never the file.
 */

type See = Pick<Viewer, "canWrite">;

export async function skillManifest(name: unknown, seq: number | undefined, viewer: See): Promise<SkillManifestResponse> {
  const { skill, version } = await resolveVersion(name, seq, viewer);
  return { name: skill.name, seq: version.seq, label: version.label, digest: version.digest, manifest: await loadManifest(version.digest) };
}

/** One file of a version, by path. The bytes are at `key` (null for the empty file, which is never stored). */
export async function findFile(name: unknown, pathRaw: unknown, seq: number | undefined, viewer: See): Promise<{ file: SkillFile; seq: number; digest: string; key: string | null }> {
  const check = checkSkillPath(pathRaw);
  if (!check.ok) throw skillError("bad_path", check.message);
  const { version } = await resolveVersion(name, seq, viewer);
  const file = (await loadManifest(version.digest)).files.find((f) => f.path === check.path);
  if (!file) throw skillError("not_found", "This version of the skill has no file at that path.", { path: check.path });
  return { file, seq: version.seq, digest: version.digest, key: file.size === 0 ? null : skillBlobKey(file.sha256) };
}

/**
 * A `Range: bytes=…` header against a file of `size` bytes.
 * null: no (usable) range — send the whole file. "unsatisfiable": answer 416.
 * Several ranges in one header are answered with the whole file, which the standard allows.
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "unsatisfiable" {
  if (!header) return null;
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {                       // the last N bytes
    const n = Number(m[2]);
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  if (start >= size) return "unsatisfiable";
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  return end < start ? null : { start, end };
}

/** The longest line kept in memory while scanning; the rest of a longer line is skipped, not stored. */
const LINE_BYTES_MAX = 256 * 1000;

/**
 * Part of one text file, by line.
 *   startLine + lines   read from line `startLine` (the file is scanned from its start);
 *   offset              start at this BYTE instead — what `nextOffset` of the previous answer
 *                       gave. Pass `startLine` (the previous `endLine + 1`) with it so the line
 *                       numbers carry on; a large file is then never scanned twice.
 */
export async function readSkillText(
  name: unknown, pathRaw: unknown,
  opts: { seq?: number; startLine?: number; lines?: number; offset?: number },
  viewer: See,
): Promise<SkillTextRead> {
  const { file, seq, key } = await findFile(name, pathRaw, opts.seq, viewer);
  if (!isTextPath(file.path)) throw skillError("not_text", undefined, { path: file.path });
  const want = Math.min(Math.max(1, Math.floor(opts.lines ?? SKILL_LIMITS.readLinesDefault)), SKILL_LIMITS.readLinesMax);
  const first = Math.max(1, Math.floor(opts.startLine ?? 1));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const empty: SkillTextRead = { path: file.path, seq, text: "", startLine: first, endLine: first - 1, totalLines: null, nextOffset: null, bytes: file.size };
  if (!key) return { ...empty, startLine: 1, endLine: 0, totalLines: 0 };
  if (offset >= file.size) return empty;

  const stream: Readable | null = await getObjectStore().openRead(key, { start: offset, end: file.size - 1 });
  if (!stream) throw skillError("no_version", "A file of this skill is missing from storage. Upload the skill again.");

  // With a byte offset the caller says which line that byte starts; without one we count from 1.
  const skip = opts.offset === undefined ? first - 1 : 0;
  const out: string[] = [];
  const decoder = new TextDecoder("utf-8");
  let lineNo = opts.offset === undefined ? 0 : first - 1;   // number of the last line fully seen
  let chars = 0;
  let pos = offset;              // absolute byte position of the next unread byte
  let nextOffset: number | null = null;
  let held: Buffer[] = [];       // the current line so far
  let heldBytes = 0;
  let full = false;
  let sawAny = false;

  const take = (line: Buffer): boolean => {
    lineNo++;
    if (lineNo <= skip) return true;
    let text = decoder.decode(line.length && line[line.length - 1] === 13 ? line.subarray(0, line.length - 1) : line);
    const room = SKILL_LIMITS.readChars - chars;
    if (text.length > room) text = `${text.slice(0, Math.max(0, room))}… [line cut]`;
    out.push(text);
    chars += text.length + 1;
    return out.length < want && chars < SKILL_LIMITS.readChars;
  };

  try {
    outer: for await (const chunk of stream as AsyncIterable<Buffer>) {
      let from = 0;
      for (;;) {
        const nl = chunk.indexOf(10, from);
        if (nl === -1) break;
        if (heldBytes < LINE_BYTES_MAX) held.push(chunk.subarray(from, nl));
        const line = held.length === 1 ? held[0] : Buffer.concat(held);
        held = []; heldBytes = 0; sawAny = false;
        pos += nl + 1 - from;
        from = nl + 1;
        if (!take(line.length > LINE_BYTES_MAX ? line.subarray(0, LINE_BYTES_MAX) : line)) {
          full = true;
          nextOffset = pos < file.size ? pos : null;
          break outer;
        }
      }
      if (from < chunk.length) {
        const rest = chunk.subarray(from);
        if (heldBytes < LINE_BYTES_MAX) held.push(rest);
        heldBytes += rest.length;
        pos += rest.length;
        sawAny = true;
      }
    }
  } finally {
    stream.destroy();
  }
  // The last line of a file that does not end in a newline.
  if (!full && sawAny) take(held.length === 1 ? held[0] : Buffer.concat(held));
  const atEnd = !full || nextOffset === null;
  const startLine = Math.max(first, 1);
  return {
    path: file.path, seq,
    text: out.join("\n"),
    startLine,
    endLine: startLine + out.length - 1,
    totalLines: atEnd ? lineNo : null,
    nextOffset: atEnd ? null : nextOffset,
    bytes: file.size,
  };
}

/**
 * Which paths a file pattern means. `*` any run without a slash, `**` any run (a slash behind it belongs to it), `?` one
 * character; everything else is literal, and letter case does not count.
 *
 * >>> WHY not a regular expression: it tries every way to share a path among the stars. Five stars and a path of 120
 * letters took more than a second, and the server answers nobody meanwhile (#card1565). Here each character of the path
 * is looked at once for each part of the pattern.
 */
export function globMatcher(glob: string): (path: string) => boolean {
  const parts = glob.toLowerCase().match(/\*\*\/?|[\s\S]/g) ?? [];
  const star = parts.map((p) => p.startsWith("*")), deep = parts.map((p) => p.startsWith("**"));
  // Entry k: the first k parts of the pattern fit the path so far. Before the first character only stars do.
  const before = [true];
  for (let k = 0; k < parts.length; k++) before.push(before[k] && star[k]);
  return (path) => {
    let here = before;
    for (const c of path.toLowerCase().split("")) {
      const next = [false];
      for (let k = 0; k < parts.length; k++) {
        next.push(star[k] ? next[k] || (here[k + 1] && (deep[k] || c !== "/")) : here[k] && (parts[k] === "?" ? c !== "/" : parts[k] === c));
      }
      here = next;
    }
    return here[parts.length];
  };
}

/**
 * Which files and lines of a skill mention something. Plain text, case-insensitive — not a
 * pattern language, so a query can never be made slow on purpose. Nor can the file pattern (`globMatcher`).
 */
export async function searchSkill(name: unknown, opts: { q: unknown; glob?: unknown; seq?: number }, viewer: See): Promise<SkillSearchResult> {
  const q = typeof opts.q === "string" ? opts.q.trim() : "";
  if (q.length < SKILL_LIMITS.searchQueryMin || q.length > SKILL_LIMITS.searchQueryMax) throw skillError("bad_query");
  let only: ((path: string) => boolean) | null = null;
  if (opts.glob !== undefined && opts.glob !== null && opts.glob !== "") {
    if (typeof opts.glob !== "string" || opts.glob.length > 200) throw skillError("bad_query", "glob is a short path pattern such as reference/*.md or **/*.py.");
    only = globMatcher(opts.glob);
  }
  const { version } = await resolveVersion(name, opts.seq, viewer);
  const files = (await loadManifest(version.digest)).files;
  const needle = q.toLowerCase();
  const hits: SkillSearchResult["hits"] = [];
  let scanned = 0, skipped = 0, budget = SKILL_LIMITS.searchBytes, truncated = false;

  for (const f of files) {
    if (only && !only(f.path)) continue;
    if (!isTextPath(f.path) || f.size > SKILL_LIMITS.textFileBytes) { skipped++; continue; }
    if (f.size === 0) { scanned++; continue; }
    if (f.size > budget) { skipped++; truncated = true; continue; }
    budget -= f.size;
    scanned++;
    const lines = (await readBlob(f)).toString("utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const at = lines[i].toLowerCase().indexOf(needle);
      if (at === -1) continue;
      const start = Math.max(0, at - 80);
      const text = `${start > 0 ? "…" : ""}${lines[i].slice(start, at + needle.length + 120).replace(/\r$/, "")}${lines[i].length > at + needle.length + 120 ? "…" : ""}`;
      hits.push({ path: f.path, line: i + 1, text });
      if (hits.length >= SKILL_LIMITS.searchHits) return { hits, scanned, skipped, truncated: true };
    }
  }
  return { hits, scanned, skipped, truncated };
}

const DIFF_PATHS_MAX = 500;

/**
 * Which paths were added, changed or removed between two versions — paths only.
 * `to` defaults to the waiting version for a caller who may review one, else the published one;
 * `from` to the published version, or, when `to` IS the published one, to nothing (so everything
 * reads as added).
 */
export async function skillDiff(name: unknown, from: number | undefined, to: number | undefined, viewer: See): Promise<SkillDiff> {
  let target = await resolveVersion(name, to, viewer);
  // Asked without a number by someone who may review: the change that is waiting, if there is one.
  if (to === undefined && viewer.canWrite && target.skill.pending) target = await resolveVersion(name, target.skill.pending.seq, viewer);
  let base: number | null = from ?? null;
  if (base === null && target.skill.published && target.skill.published.seq !== target.version.seq) base = target.skill.published.seq;
  const before = base === null ? [] : (await loadManifest((await resolveVersion(name, base, viewer)).version.digest)).files;
  const d = diffFiles(before, (await loadManifest(target.version.digest)).files);
  const truncated = d.added.length > DIFF_PATHS_MAX || d.changed.length > DIFF_PATHS_MAX || d.removed.length > DIFF_PATHS_MAX;
  return {
    from: base, to: target.version.seq,
    added: d.added.slice(0, DIFF_PATHS_MAX), changed: d.changed.slice(0, DIFF_PATHS_MAX), removed: d.removed.slice(0, DIFF_PATHS_MAX),
    truncated,
  };
}

/**
 * The whole skill as one .zip, with the skill's folder at the top — the shape claude.ai's
 * "Upload skill" and `unzip` into `~/.claude/skills/` both expect.
 */
export async function skillPackage(name: unknown, seq: number | undefined, viewer: See): Promise<{ filename: string; bytes: Uint8Array; digest: string }> {
  const { skill, version } = await resolveVersion(name, seq, viewer);
  if (version.bytes > SKILL_LIMITS.packageZipBytes) {
    throw skillError("too_large", `This skill is larger than 100 MB, the most a .zip download carries. Install it with: phd skills install ${skill.name}`, { limit: SKILL_LIMITS.packageZipBytes });
  }
  // Piece by piece: each file is read, packed and dropped, so only the packed bytes are held.
  const zip = new ZipWriter(deflateRaw);
  const pieces: Uint8Array[] = [];
  for (const f of (await loadManifest(version.digest)).files) pieces.push(zip.add(`${skill.name}/${f.path}`, await readBlob(f)));
  pieces.push(zip.finish());
  return { filename: `${skill.name}.zip`, bytes: Buffer.concat(pieces), digest: version.digest };
}
