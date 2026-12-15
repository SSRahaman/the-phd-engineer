/**
 * The rules for a skill's name, its file paths and its manifest — the agent's OWN copy.
 *
 * >>> WHY a copy and not an import: this package has zero dependencies and ships alone (npm, the
 * plugin), so it cannot load the dashboard's `src/lib/skills/contract.ts`. The two are kept the
 * same by one shared file of test vectors, `test/fixtures/skill-contract.json` in the dashboard:
 * the dashboard's test/skillsContract.test.ts and this package's test/skills-library.test.mjs both
 * run it. A change to a rule is a change to the vectors first, then to both sides.
 *
 * >>> RESTRICTION: the dashboard is NOT trusted with this machine's file system. Every path in a
 * manifest is checked here before one byte is written, and the manifest's digest is recomputed
 * here (`manifestDigest`) — a server (or anything between it and this machine) that sends
 * `../../.ssh/authorized_keys`, a Windows device name or a path with a hidden character gets a
 * refusal, not a file.
 */
import { createHash } from "node:crypto";

export const MANIFEST_SCHEMA = "phd-skill-manifest/1";
/** Written by `phd skills install` into the skill folder. A skill never holds a file with this name. */
export const SKILL_MARKER_FILE = ".phd-skill.json";
export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Decimal megabytes and kilobytes, as the dashboard counts them. */
export const SKILL_LIMITS = Object.freeze({
  pathChars: 512,
  pathSegments: 16,
  segmentChars: 120,
  /** a lite install leaves files larger than this in the cloud */
  liteFileBytes: 256_000,
  /** a skill larger than this is installed lite unless `--full` is given */
  liteAboveBytes: 50_000_000,
  /** the most files one skill may hold; a manifest with more is refused */
  filesMax: 5000,
});

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Names the agent installs itself (`phd setup`); the library never holds a skill under them. */
const RESERVED = ["the-phd-engineer", "the-phd-engineer-cloud"];
/** Names the dashboard's own addresses use under /api/skills/. */
const APP_NAMES = ["uploads", "import", "publish-all", "sync"];

/**
 * Check a skill name. Never trims and never lower-cases: the caller gives the name it means.
 * @returns {{ ok: true, name: string } | { ok: false, code: "bad_name" | "reserved", message: string }}
 */
export function checkSkillName(input) {
  if (typeof input !== "string" || !SKILL_NAME_RE.test(input)) {
    return { ok: false, code: "bad_name", message: "A skill name is 1 to 64 characters: lower-case letters, digits and hyphens, starting with a letter or digit." };
  }
  if (input.includes("--") || input.endsWith("-")) {
    return { ok: false, code: "bad_name", message: "A skill name cannot end with a hyphen or hold two hyphens in a row." };
  }
  if (RESERVED.includes(input)) return { ok: false, code: "reserved", message: "That name belongs to the agent's own skill. Choose another." };
  if (APP_NAMES.includes(input)) return { ok: false, code: "reserved", message: "That name is used by the app itself. Choose another." };
  return { ok: true, name: input };
}

/** The comparison key of a path: NFC, lower-cased. Never locale-aware. */
export const skillPathKey = (p) => p.normalize("NFC").toLowerCase();

// Invisible and format characters a name may not contain (inclusive code point ranges): direction
// overrides, zero-width characters, tag characters. The same list as the dashboard's.
const INVISIBLE = [
  [0x0080, 0x009f], [0x00ad, 0x00ad], [0x034f, 0x034f], [0x061c, 0x061c], [0x115f, 0x1160],
  [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e],
  [0x2060, 0x206f], [0x3164, 0x3164], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];
const FORBIDDEN_CHARS = new Set(["<", ">", ":", '"', "|", "?", "*"]);
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const PATH_TOO_LONG = `A path can be at most ${SKILL_LIMITS.pathChars} characters and ${SKILL_LIMITS.pathSegments} folders deep, and each name at most ${SKILL_LIMITS.segmentChars} characters.`;

function isRefusedSegment(key) {
  return key === ".git" || key === "node_modules" || key === "__pycache__" || key === ".venv"
    || key === "__macosx" || key === ".ds_store" || key === "thumbs.db" || key === "desktop.ini"
    || key === SKILL_MARKER_FILE || key === ".env" || key.startsWith(".env.") || key.startsWith("._");
}

function segmentProblem(seg) {
  if (seg === "") return "A path cannot contain // (an empty folder name).";
  if (seg === "." || seg === "..") return "A path cannot use . or .. as a folder name.";
  if (seg.length > SKILL_LIMITS.segmentChars) return PATH_TOO_LONG;
  for (const ch of seg) {
    const cp = ch.codePointAt(0) ?? 0;
    // >>> RESTRICTION: these messages never echo the segment — it holds a character that would
    // garble the terminal.
    if (cp <= 0x1f || cp === 0x7f) return "Names cannot contain control characters (tabs, line breaks and the like).";
    if (cp >= 0xd800 && cp <= 0xdfff) return "Names must be valid text (this one holds a broken character).";
    if (INVISIBLE.some(([lo, hi]) => cp >= lo && cp <= hi)) return "Names cannot contain invisible characters (zero-width spaces and joiners, direction marks and the like).";
    if (FORBIDDEN_CHARS.has(ch)) return 'Names cannot contain any of < > : " | ? *';
  }
  if (/^ /.test(seg)) return "A name cannot start with a space.";
  if (/[. ]$/.test(seg)) return "A name cannot end with a dot or a space.";
  if (WINDOWS_DEVICE.test(seg)) return "That is a name Windows keeps for devices (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9).";
  return null;
}

/**
 * The ONLY way a path from a manifest becomes a path on this disk. Relative, `/`-separated, never trimmed.
 * @returns {{ ok: true, path: string, pathKey: string, segments: string[] } | { ok: false, code: "bad_path", message: string }}
 */
export function checkSkillPath(input) {
  const bad = (message) => ({ ok: false, code: "bad_path", message });
  if (typeof input !== "string") return bad("Give each path as text, for example references/guide.md.");
  if (input.length > SKILL_LIMITS.pathChars * 8) return bad(PATH_TOO_LONG);
  const p = input.normalize("NFC");
  if (p === "") return bad("A path cannot be empty.");
  if (p.includes("\\")) return bad("Use / between folders, not \\.");
  if (p.startsWith("/")) return bad("A path is relative to the skill folder: leave out the leading /.");
  if (p.startsWith("~")) return bad("A path cannot start with ~.");
  if (p.endsWith("/")) return bad("A file path cannot end with /.");
  const segments = p.split("/");
  for (const seg of segments) {
    const why = segmentProblem(seg);
    if (why) return bad(why);
  }
  if (p.length > SKILL_LIMITS.pathChars || segments.length > SKILL_LIMITS.pathSegments) return bad(PATH_TOO_LONG);
  const pathKey = skillPathKey(p);
  if (pathKey.split("/").some(isRefusedSegment)) return bad("That name is never kept in a skill (.git, node_modules, __pycache__, .venv, .env files and system files are left out).");
  return { ok: true, path: p, pathKey, segments };
}

/**
 * Order two strings by Unicode code point (the order their UTF-8 bytes sort in).
 * >>> WHY not `<`: JavaScript compares UTF-16 units, which puts an emoji before `～` (U+FF5E).
 */
/**
 * Should a push leave this path out? → the reason, or null to keep it. Run on the RAW relative
 * path (with `/`), before `checkSkillPath`: the things a folder on a real disk carries that are not
 * part of the skill. The dashboard's `ingestSkip`, proven the same by the shared vectors.
 */
export function ingestSkip(rawPath) {
  for (const key of String(rawPath).normalize("NFC").toLowerCase().split("/")) {
    if (key === "__macosx" || key === ".ds_store" || key === "thumbs.db" || key === "desktop.ini" || key.startsWith("._")) return "system file";
    if (key === ".git") return "git data";
    if (key === "node_modules" || key === "__pycache__" || key === ".venv") return "installed packages";
    if (key === ".env" || key.startsWith(".env.")) return "environment file";
    if (key === SKILL_MARKER_FILE) return "install marker";
  }
  return null;
}

export function compareCodePoints(a, b) {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
    const cx = x.value.codePointAt(0) ?? 0;
    const cy = y.value.codePointAt(0) ?? 0;
    if (cx !== cy) return cx < cy ? -1 : 1;
  }
}

export const isSha256 = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** The canonical text of a manifest: fixed key order, no spaces, files in code point order. */
export function canonicalManifest(name, files) {
  const sorted = [...files].sort((a, b) => compareCodePoints(a.path, b.path));
  const rows = sorted.map((f) => `{"path":${JSON.stringify(f.path)},"size":${f.size},"sha256":"${f.sha256}"}`);
  return `{"schema":"${MANIFEST_SCHEMA}","name":${JSON.stringify(name)},"files":[${rows.join(",")}]}`;
}

/** A version's digest: the SHA-256 of its canonical manifest as UTF-8. */
export const manifestDigest = (name, files) => createHash("sha256").update(canonicalManifest(name, files), "utf8").digest("hex");

/** Does a lite install leave this file in the cloud? */
export const liteSkips = (file) => file.path !== "SKILL.md" && file.size > SKILL_LIMITS.liteFileBytes;

/**
 * Check the file list a dashboard sent for `name`, before anything is written.
 * @returns {{ ok: true, files: { path: string, size: number, sha256: string }[], bytes: number, digest: string } | { ok: false, message: string }}
 */
export function checkManifest(name, input) {
  const bad = (message) => ({ ok: false, message });
  if (!Array.isArray(input) || input.length === 0) return bad("the dashboard sent no file list for this skill");
  if (input.length > SKILL_LIMITS.filesMax) return bad(`the file list holds more than ${SKILL_LIMITS.filesMax} files`);
  const files = [];
  const seen = new Set();
  let bytes = 0;
  for (const f of input) {
    if (!f || typeof f !== "object") return bad("the file list holds an entry that is not a file");
    const p = checkSkillPath(f.path);
    if (!p.ok) return bad(`the file list holds a path this machine will not write. ${p.message}`);
    if (!Number.isSafeInteger(f.size) || f.size < 0) return bad("the file list holds a file with no valid size");
    if (!isSha256(f.sha256)) return bad("the file list holds a file with no valid SHA-256");
    // >>> two paths that differ only in case are one file on macOS and Windows: the second would replace the first
    if (seen.has(p.pathKey)) return bad("the file list names the same file twice (paths that differ only in case count as one)");
    seen.add(p.pathKey);
    // >>> a file cannot also be a folder: `a` and `a/b.md` in one list would make the second write fail halfway
    files.push({ path: p.path, size: f.size, sha256: f.sha256 });
    bytes += f.size;
  }
  for (const f of files) {
    const parts = skillPathKey(f.path).split("/");
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join("/"))) return bad("the file list uses one name as both a file and a folder");
  }
  if (!files.some((f) => f.path === "SKILL.md")) return bad("the file list has no SKILL.md");
  return { ok: true, files, bytes, digest: manifestDigest(name, files) };
}
