/**
 * The skills-library CONTRACT — the one file every side of "Skills" agrees on.
 * Design: docs/designs/skills-library.md (where that text and this file differ, this file wins).
 *
 * Who reads it:
 *  - the dashboard backend: `src/lib/skills/*` (zip, content, service, uploads, read, gc) and the
 *    routes under `src/app/api/skills/`, plus the MCP tools and the start brief;
 *  - the dashboard UI: `src/components/skills/*` imports the TYPES and the pure helpers (the browser
 *    hashes a dropped folder and must reach the same digest the server computes);
 *  - the agent (`the-phd-engineer/lib/skillPaths.mjs`) keeps a hand copy of the name, path, ingest
 *    and manifest rules and proves it matches by running `test/fixtures/skill-contract.json`.
 *
 * >>> RESTRICTION: this file imports NOTHING — not `server-only`, not node:*, not another module.
 * A client component imports it, the agent copies it, and the tests load it bare. Anything that
 * needs crypto, a store or the network belongs in `service.ts` & co., not here.
 *
 * >>> RULE: frozen. Four groups build against it at once (store, backend, agent, screens). Adding an
 * optional field is the only change that needs no agreement.
 *
 * >>> RULE: sizes are DECIMAL (1 MB = 1,000,000 bytes), the same unit `lib/auth/policy.ts` and the
 * docs contract use — so "8 MB" means the same number on both sides of a request.
 */

// ───────────────────────────────────────────────────────────────────────────── units & limits

export const KB = 1_000;
export const MB = 1_000_000;

/** Env: the largest ONE skill version may be, in MB. Read by `config.ts`. */
export const SKILLS_MAX_ENV = "PHD_SKILLS_MAX_MB";
/** Env: what the whole library may hold (current versions), in MB. Read by `config.ts`. */
export const SKILLS_QUOTA_ENV = "PHD_SKILLS_QUOTA_MB";

/** Every number the skills library enforces. The error code a limit produces is in the comment. */
export const SKILL_LIMITS = {
  /** one file of a skill — 413 too_large */
  fileBytes: 512 * MB,
  /** default for one skill version, in MB (env PHD_SKILLS_MAX_MB) — 413 too_large */
  defaultSkillMb: 2_000,
  /** default for the whole library, in MB (env PHD_SKILLS_QUOTA_MB); current versions — 413 quota */
  defaultQuotaMb: 20_480,
  /** files in one version — 413 too_many */
  filesPerSkill: 5_000,
  /**
   * `SKILL.md` — 413 too_large.
   * >>> WHY 128,000: Claude Code skips a SKILL.md "over 128 KB"; decimal is the smaller reading, so
   * a file accepted here loads whichever unit Claude Code means. Same number as the docs contract.
   */
  skillMdBytes: 128 * KB,
  /** front matter `description` — 422 skill_content (the Agent Skills format's own bound) */
  descriptionChars: 1_024,
  /** a version note */
  noteChars: 200,
  /** tags on a skill — 400 bad_request */
  tagsMax: 12,
  tagChars: 32,
  /** a version label taken from the front matter (`metadata.version`) */
  labelChars: 40,
  /** path bounds — 400 bad_path. Lengths are JavaScript string lengths (UTF-16 units). */
  pathChars: 512,
  pathSegments: 16,
  segmentChars: 120,
  /** a `.zip` sent in one request — 413. >>> RULE: equals MAX_UPLOAD_BODY in lib/auth/policy.ts (a test checks). */
  zipBytes: 32 * MB,
  /** what one `.zip` may unpack to — 413 too_large (a zip bomb stops here) */
  zipInflatedBytes: 256 * MB,
  /** entries one `.zip` may list — 413 too_many */
  zipEntries: 10_000,
  /** one part of a file sent THROUGH the app (the client splits a larger file) */
  partBytes: 8 * MB,
  /**
   * A file larger than this goes straight to the bucket (a signed URL) where the backend can sign,
   * and is answered with a redirect on download.
   */
  directBytes: 8 * MB,
  /** one text file sent as JSON, searched, or scanned for review flags — 413 too_large */
  textFileBytes: 2 * MB,
  /** a `PUT …/text` request. >>> RULE: equals MAX_JSON_BODY in lib/auth/policy.ts (a test checks). */
  textRequestBytes: 8 * MB,
  /** version rows kept per skill; older ones are pruned in the same write (never the published one) */
  versionsKept: 50,
  /** an upload session lives this long — 410 expired */
  uploadMinutes: 60,
  /** open upload sessions one caller may hold — 429 rate_limited */
  uploadsPerCaller: 10,
  /** lifetime of a signed PUT (upload) and a signed GET (download) URL, in seconds */
  signedPutSeconds: 1_800,
  signedGetSeconds: 300,
  /** `package.zip` is built in memory — 413 too_large past this */
  packageZipBytes: 100 * MB,
  /** a deleted skill can be restored for this many days */
  deletedDays: 30,
  /** a blob nothing refers to is deleted once it is this old (an upload in flight is younger) */
  gcGraceHours: 24,
  /** MCP / text read bounds */
  readLinesDefault: 400,
  readLinesMax: 2_000,
  readChars: 60_000,
  /** search inside one skill — 400 bad_query */
  searchQueryMin: 2,
  searchQueryMax: 200,
  searchHits: 50,
  searchBytes: 20 * MB,
  /** the "Skills in the cloud library" block of the start brief */
  briefChars: 1_200,
  briefDescriptionChars: 100,
  /** a lite install leaves files larger than this in the cloud (never SKILL.md) */
  liteFileBytes: 256 * KB,
  /** an install is lite by default when the version is larger than this */
  liteAboveBytes: 50 * MB,
  /**
   * A skill is LARGE — and is flagged `noindex` when it has no top-level `index.md` — when its text
   * files other than SKILL.md number more than `indexAboveFiles` or hold more than `indexAboveBytes`.
   * >>> WHY these two numbers: up to about eight files, SKILL.md can name each one and serves as its
   * own index; past that, or past a quarter of a megabyte of text (roughly a long book chapter),
   * Claude can no longer see from SKILL.md alone which file holds what, and starts searching.
   */
  indexAboveFiles: 8,
  indexAboveBytes: 256 * KB,
} as const;

/** The manifest format name. A different shape gets a different name, never a silent change. */
export const MANIFEST_SCHEMA = "phd-skill-manifest/1";

/** SHA-256 of zero bytes: the empty file needs no upload and no blob. */
export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** The file the agent writes into an installed skill folder to say "the library owns this". */
export const SKILL_MARKER_FILE = ".phd-skill.json";

/** The largest sequence number a skill's versions can reach (ids are 6 digits). */
export const SEQ_MAX = 999_999;

// ───────────────────────────────────────────────────────────────────────────── stored shapes

/** One file of a skill version. */
export interface SkillFile {
  /** clean relative path, `/`-separated, NFC (see `checkSkillPath`) */
  path: string;
  /** bytes */
  size: number;
  /** lower-case hex SHA-256 of the bytes */
  sha256: string;
}

/**
 * The file list of one version, stored at `skills/manifests/<digest>.json` as `canonicalManifest`
 * writes it. Its digest is the SHA-256 of exactly those bytes.
 */
export interface SkillManifest {
  schema: typeof MANIFEST_SCHEMA;
  name: string;
  files: SkillFile[];
}

/** Where a version stands. */
export type SkillVersionState = "pending" | "published" | "superseded" | "rejected";

/** Something in a version a person should look at before it reaches Claude (design §4.3). */
export type SkillFlag = "tools" | "hooks" | "commands" | "secret" | "scripts" | "noindex" | "links";

/**
 * What each flag means, in the words the screen shows.
 * `blocks`: a person's own upload is NOT published automatically while this flag is set.
 */
export const SKILL_FLAGS: Readonly<Record<SkillFlag, { blocks: boolean; label: string; text: string }>> = {
  tools: {
    blocks: true,
    label: "Pre-approves tools",
    text: "SKILL.md sets allowed-tools: while this skill is active Claude may use those tools without asking.",
  },
  hooks: {
    blocks: true,
    label: "Defines hooks",
    text: "SKILL.md sets hooks: commands that run by themselves on Claude Code events.",
  },
  commands: {
    blocks: true,
    label: "Runs commands on load",
    text: "SKILL.md holds a shell command that runs the moment the skill is loaded.",
  },
  secret: {
    blocks: true,
    label: "May hold a secret",
    text: "A file looks like it holds a key, token or password. Remove it, or publish only if it is a placeholder.",
  },
  scripts: {
    blocks: false,
    label: "Contains scripts",
    text: "The skill ships script files Claude may run.",
  },
  noindex: {
    blocks: false,
    label: "No index.md",
    text: "A large skill with no index.md at its top. Claude has to search to find the right file; an index.md that lists every topic with its file lets it read only what a task needs (see the skill template on the App global skills page).",
  },
  links: {
    blocks: false,
    label: "Links to missing files",
    text: "SKILL.md or index.md sends Claude to a file that is not in the skill.",
  },
};

/** A pointer from a skill to one of its versions. */
export interface SkillRef {
  seq: number;
  digest: string;
  label: string;
  /** ISO time the version got this role (published, or arrived as pending) */
  at: string;
  /** display name of who did it */
  by: string;
}

/**
 * What a list shows of a waiting version as a REQUEST, kept on the skill's row so that no list
 * reads a row per skill (`refreshSkill` copies them from the version row). All optional: a row
 * written before 20 Dec 2026 has none until its skill next changes.
 */
export interface SkillRequestFacts {
  /** what the sender said changed and where it came from ("" when nothing was said) */
  note?: string;
  /** "ai": it arrived with a token (Claude, a device, a script); "you": a person sent it from the dashboard */
  from?: "you" | "ai";
  changes?: SkillChangeCounts;
}

/** The row of one skill (`skills/<name>`). */
export interface SkillDoc {
  name: string;
  /** a display title: the first `# heading` of SKILL.md, else the name in words */
  title: string;
  /** the PUBLISHED version's description (the pending one's while nothing is published) */
  description: string;
  tags: string[];
  /** the version Claude and the devices are given; null until the owner publishes one */
  published: SkillRef | null;
  /** the newest version the owner has not decided on yet; null when there is none */
  pending: (SkillRef & { flags: SkillFlag[] } & SkillRequestFacts) | null;
  /** the last sequence number handed out */
  seq: number;
  /** version rows currently kept */
  versions: number;
  /** files and bytes of the published version (of the pending one while nothing is published) */
  files: number;
  bytes: number;
  /** install on every linked device at its next session start */
  autoInstall: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  /** ISO time of a soft delete; absent on a live skill */
  deletedAt?: string;
  deletedBy?: string;
}

/** How many paths a version adds, changes and removes against the one published when it arrived. */
export interface SkillChangeCounts {
  added: number;
  changed: number;
  removed: number;
}

/** The row of one version (`skillVersions/<name>/<seqId(seq)>`). */
export interface SkillVersionDoc {
  seq: number;
  digest: string;
  label: string;
  description: string;
  files: number;
  bytes: number;
  note: string;
  state: SkillVersionState;
  flags: SkillFlag[];
  /** up to 20 paths behind the `secret` and `scripts` flags (never the matched text) */
  flagPaths: string[];
  /** up to 20 files SKILL.md or index.md send Claude to that are not in the skill (the `links` flag) */
  missingLinks?: string[];
  changes: SkillChangeCounts;
  createdAt: string;
  createdBy: string;
  /** "ai" when it arrived with a token, "you" when a person sent it from the dashboard */
  by: "you" | "ai";
  publishedAt?: string;
  publishedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
}

// ───────────────────────────────────────────────────────────────────────────── wire shapes

/** One skill as every list and detail answer shows it. */
export interface SkillSummary {
  name: string;
  title: string;
  description: string;
  tags: string[];
  published: SkillRef | null;
  pending: (SkillRef & { flags: SkillFlag[] } & SkillRequestFacts) | null;
  files: number;
  bytes: number;
  versions: number;
  autoInstall: boolean;
  /** linked devices that installed it, and how many of those hold an older version */
  devices: { installed: number; behind: number };
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt?: string;
}

/** GET /api/skills */
export interface SkillsList {
  skills: SkillSummary[];
  /** `deleted`: how many deleted skills can still be restored — counted only for a person who may publish, else 0 */
  totals: { skills: number; bytes: number; pending: number; deleted: number };
  limits: { skillBytes: number; quotaBytes: number; fileBytes: number; filesPerSkill: number };
  /** may THIS caller publish (the owner, signed in; never a member, never a token)? The screen hides the buttons otherwise. */
  canPublish: boolean;
  /** can the backend hand out direct-to-bucket upload URLs right now? (false on a local disk) */
  directUpload: boolean;
}

export type SkillVersionView = SkillVersionDoc;

/** One device's install of a skill. */
export interface SkillInstallView {
  deviceId: string;
  deviceName: string;
  seq: number;
  label: string;
  digest: string;
  scope: "user" | "project";
  lite: boolean;
  at: string;
  /** holds an older version than the published one */
  behind: boolean;
}

/** GET /api/skills/{name} */
export interface SkillDetail {
  skill: SkillSummary;
  versions: SkillVersionView[];
  /** which version `files` and `skillMd` describe: the published one, else the pending one */
  shown: { seq: number; digest: string; label: string } | null;
  files: SkillFile[];
  /** SKILL.md of the shown version (≤ 128 KB) */
  skillMd: string;
  installs: SkillInstallView[];
  canPublish: boolean;
}

/** GET /api/skills/{name}/manifest */
export interface SkillManifestResponse {
  name: string;
  seq: number;
  label: string;
  digest: string;
  manifest: SkillManifest;
}

/** GET /api/skills/{name}/diff?from=&to= */
export interface SkillDiff {
  from: number | null;
  to: number;
  added: string[];
  changed: string[];
  removed: string[];
  truncated: boolean;
}

/** POST /api/skills/uploads */
export interface SkillUploadBody {
  name: string;
  note?: string;
  files: SkillFile[];
}

/** One blob the server still needs. */
export interface SkillUploadTarget {
  sha256: string;
  size: number;
  /** present → PUT the whole file to this URL with `headers`; absent → send it through the app in parts */
  url?: string;
  headers?: Record<string, string>;
}

export type SkillUploadStart =
  | { unchanged: true; skill: SkillSummary }
  | {
      unchanged: false;
      uploadId: string;
      digest: string;
      expiresAt: string;
      partBytes: number;
      missing: SkillUploadTarget[];
    };

/** POST /api/skills/uploads/{id}/commit, POST /api/skills/import, PUT /api/skills/{name}/text */
export interface SkillCommitResult {
  skill: SkillSummary;
  version: SkillVersionView;
  /** true: Claude and the devices get it now. false: it is an update request and waits for the owner. */
  published: boolean;
  flags: SkillFlag[];
  /** the newest version already had this digest; nothing was written */
  unchanged: boolean;
  /** paths an import left out (`ingestSkip`), at most 50 */
  skipped?: string[];
}

/** PUT /api/skills/{name}/text */
export interface SkillTextBody {
  files?: { path: string; content: string }[];
  remove?: string[];
  note?: string;
  /** "replace": the files ARE the skill. "merge" (default when the skill exists): start from the newest version. */
  mode?: "replace" | "merge";
}

/** GET /api/skills/{name}/text */
export interface SkillTextRead {
  path: string;
  seq: number;
  text: string;
  startLine: number;
  endLine: number;
  /** null when the file was not read to its end */
  totalLines: number | null;
  /** pass as `offset` to read on; null at the end of the file */
  nextOffset: number | null;
  bytes: number;
}

/** GET /api/skills/{name}/search */
export interface SkillSearchResult {
  hits: { path: string; line: number; text: string }[];
  /** text files looked into, and files left out (binary, too large, past the byte budget) */
  scanned: number;
  skipped: number;
  truncated: boolean;
}

/** One installed skill, as a device reports it. */
export interface SkillInstalled {
  name: string;
  digest: string;
  seq: number;
  scope: "user" | "project";
  lite: boolean;
}

/** POST /api/skills/sync */
export interface SkillSyncBody {
  installed: SkillInstalled[];
}

export interface SkillSyncItem {
  name: string;
  seq: number;
  label: string;
  digest: string;
  bytes: number;
}

export interface SkillSyncResult {
  /** installed here, and the library has published something else since */
  updates: SkillSyncItem[];
  /** marked "on every device" and not installed here */
  autoInstall: SkillSyncItem[];
  /** installed here, but deleted from the library (the device keeps the folder and says so) */
  removed: string[];
}

// ───────────────────────────────────────────────────────────────────────────── errors

/** Every `code` a skills route can answer with. The wire shape is `{error, code, ...extra}`. */
export type SkillErrorCode =
  | "bad_name" | "reserved" | "bad_path" | "bad_request" | "bad_manifest" | "bad_zip" | "bad_query"
  | "sha_mismatch"
  | "not_found" | "no_version" | "no_upload"
  | "incomplete" | "conflict"
  | "expired"
  | "too_large" | "too_many" | "quota"
  | "not_text"
  | "skill_content"
  | "rate_limited";

/** The HTTP status each code is sent with. */
export const SKILL_ERROR_STATUS: Readonly<Record<SkillErrorCode, number>> = {
  bad_name: 400, reserved: 400, bad_path: 400, bad_request: 400, bad_manifest: 400, bad_zip: 400, bad_query: 400,
  sha_mismatch: 400,
  not_found: 404, no_version: 404, no_upload: 404,
  incomplete: 409, conflict: 409,
  expired: 410,
  too_large: 413, too_many: 413, quota: 413,
  not_text: 415,
  skill_content: 422,
  rate_limited: 429,
};

/** A plain-language default per code; a route may say something more specific. */
export const SKILL_ERROR_TEXT: Readonly<Record<SkillErrorCode, string>> = {
  bad_name: "A skill name is 1 to 64 lower-case letters, digits and hyphens, and starts with a letter or digit.",
  reserved: "That name belongs to a skill the agent installs itself. Choose another.",
  bad_path: "A file in the skill has a path that is not allowed.",
  bad_request: "The request is missing something it needs, or a value has the wrong type.",
  bad_manifest: "The list of files is not valid.",
  bad_zip: "That .zip could not be read safely.",
  bad_query: `Search for ${SKILL_LIMITS.searchQueryMin} to ${SKILL_LIMITS.searchQueryMax} characters.`,
  sha_mismatch: "A file arrived damaged (its checksum did not match). Send it again.",
  not_found: "There is no skill with that name.",
  no_version: "That version of the skill is no longer kept.",
  no_upload: "That upload is not known. Start it again.",
  incomplete: "Some files have not arrived yet.",
  conflict: "The skill changed while this was being saved. Try again.",
  expired: "That upload ran out of time. Start it again.",
  too_large: "That is too big.",
  too_many: `A skill can hold at most ${SKILL_LIMITS.filesPerSkill.toLocaleString("en-US")} files.`,
  quota: "The skills library is full. Delete skills you no longer need, or ask an admin to raise the limit.",
  not_text: "That file is not text, so it cannot be shown or changed here.",
  skill_content: "SKILL.md was not accepted. The reasons say what to change.",
  rate_limited: "Too many uploads are open at once. Finish or cancel one, then try again.",
};

/** What an error may carry besides `error` and `code`. */
export interface SkillErrorExtra {
  /** the path the problem is about */
  path?: string;
  /** every reason a SKILL.md was refused (422 skill_content) */
  reasons?: string[];
  /** blobs a commit still needs (409 incomplete) */
  missing?: { sha256: string; size: number }[];
  /** the limit that was passed, in bytes or items */
  limit?: number;
}

export interface SkillErrorBody extends SkillErrorExtra {
  error: string;
  code: SkillErrorCode;
}

/** The error every skills module throws; a route turns it into `json(e.body(), e.status)`. */
export class SkillError extends Error {
  readonly status: number;
  readonly code: SkillErrorCode;
  readonly extra: SkillErrorExtra;
  constructor(status: number, code: SkillErrorCode, message?: string, extra: SkillErrorExtra = {}) {
    super(message ?? SKILL_ERROR_TEXT[code]);
    this.name = "SkillError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
  body(): SkillErrorBody {
    return { ...this.extra, error: this.message, code: this.code };
  }
}

/** Build a SkillError with the code's usual status. */
export function skillError(code: SkillErrorCode, message?: string, extra?: SkillErrorExtra): SkillError {
  return new SkillError(SKILL_ERROR_STATUS[code], code, message, extra);
}

// ───────────────────────────────────────────────────────────────────────────── names

/**
 * A skill name: the Agent Skills format's rule (lower-case letters, digits, hyphens; ≤ 64), and the
 * folder name on every device.
 * >>> RULE: the same expression as `SKILL_NAME_RE` in the docs contract (a test compares the two).
 */
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Names the agent installs itself; the library never holds a skill under them. */
export const RESERVED_SKILL_NAMES: readonly string[] = ["the-phd-engineer", "the-phd-engineer-cloud"];

/**
 * Names the app's own addresses use. `/api/skills/uploads` is the upload session, so a skill
 * called "uploads" could never be opened at `/api/skills/{name}`.
 * >>> RULE: a new fixed address directly under `/api/skills/` adds its name here, in the same change.
 */
export const APP_SKILL_NAMES: readonly string[] = ["uploads", "import", "publish-all", "sync"];

export type SkillNameCheck = { ok: true; name: string } | { ok: false; code: "bad_name" | "reserved"; message: string };

/** Check a skill name. Never trims and never lower-cases: the caller sends the name it means. */
export function checkSkillName(input: unknown): SkillNameCheck {
  if (typeof input !== "string" || !SKILL_NAME_RE.test(input)) {
    return { ok: false, code: "bad_name", message: SKILL_ERROR_TEXT.bad_name };
  }
  // >>> WHY "--" and a trailing hyphen are refused although the expression allows them: the Agent
  // Skills format forbids both, and claude.ai rejects an upload whose name has them.
  if (input.includes("--") || input.endsWith("-")) {
    return { ok: false, code: "bad_name", message: "A skill name cannot end with a hyphen or hold two hyphens in a row." };
  }
  if (RESERVED_SKILL_NAMES.includes(input)) {
    return { ok: false, code: "reserved", message: SKILL_ERROR_TEXT.reserved };
  }
  if (APP_SKILL_NAMES.includes(input)) {
    return { ok: false, code: "reserved", message: "That name is used by the app itself. Choose another." };
  }
  return { ok: true, name: input };
}

// ───────────────────────────────────────────────────────────────────────────── paths

/** The comparison key of a path: NFC, lower-cased. Never locale-aware. */
export function skillPathKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

export interface CleanSkillPath {
  /** NFC path, no leading or trailing `/` */
  path: string;
  /** `path` lower-cased — what uniqueness is decided on */
  pathKey: string;
  segments: string[];
}

export type SkillPathCheck = ({ ok: true } & CleanSkillPath) | { ok: false; code: "bad_path"; message: string };

const PATH_TOO_LONG = `A path can be at most ${SKILL_LIMITS.pathChars} characters and ${SKILL_LIMITS.pathSegments} folders deep, and each name at most ${SKILL_LIMITS.segmentChars} characters.`;

/**
 * Invisible and format characters a name may not contain (inclusive code point ranges).
 * >>> WHY: a path is shown to people and to Claude. Direction overrides make `evil‮dm.sh` read as
 * `hs.md`; zero-width characters make two different names look the same; tag characters carry hidden
 * text to a model. The same list as the docs path rules (`lib/docs/paths.ts`).
 */
const INVISIBLE: readonly (readonly [number, number])[] = [
  [0x0080, 0x009f], [0x00ad, 0x00ad], [0x034f, 0x034f], [0x061c, 0x061c], [0x115f, 0x1160],
  [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e],
  [0x2060, 0x206f], [0x3164, 0x3164], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];
const FORBIDDEN_CHARS = new Set(["<", ">", ":", '"', "|", "?", "*"]);
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Names a skill never holds, on the lower-cased segment. A manifest that lists one is refused; a
 * client leaves them out first (`ingestSkip`) and says so.
 * >>> WHY: `.git` and `node_modules` are a checkout's baggage, not the skill; `.env` files are where
 * secrets live; the marker file is written by the agent on install and must never come from a skill.
 */
function isRefusedSegment(key: string): boolean {
  return key === ".git" || key === "node_modules" || key === "__pycache__" || key === ".venv"
    || key === "__macosx" || key === ".ds_store" || key === "thumbs.db" || key === "desktop.ini"
    || key === SKILL_MARKER_FILE || key === ".env" || key.startsWith(".env.") || key.startsWith("._");
}

function segmentProblem(seg: string): string | null {
  if (seg === "") return "A path cannot contain // (an empty folder name).";
  if (seg === "." || seg === "..") return "A path cannot use . or .. as a folder name.";
  if (seg.length > SKILL_LIMITS.segmentChars) return PATH_TOO_LONG;
  for (const ch of seg) {
    const cp = ch.codePointAt(0) ?? 0;
    // >>> RESTRICTION: these messages never echo the segment — it holds a character that would
    // garble a log line or the screen.
    if (cp <= 0x1f || cp === 0x7f) return "Names cannot contain control characters (tabs, line breaks and the like).";
    if (cp >= 0xd800 && cp <= 0xdfff) return "Names must be valid text (this one holds a broken character).";
    if (INVISIBLE.some(([lo, hi]) => cp >= lo && cp <= hi)) {
      return "Names cannot contain invisible characters (zero-width spaces and joiners, direction marks and the like).";
    }
    if (FORBIDDEN_CHARS.has(ch)) return 'Names cannot contain any of < > : " | ? *';
  }
  if (/^ /.test(seg)) return "A name cannot start with a space.";
  if (/[. ]$/.test(seg)) return "A name cannot end with a dot or a space.";
  if (WINDOWS_DEVICE.test(seg)) return "That is a name Windows keeps for devices (CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9).";
  return null;
}

/**
 * The ONLY way a path from a request, a `.zip`, a manifest or a device becomes a skill path.
 * A file path: relative, `/`-separated, never trimmed.
 */
export function checkSkillPath(input: unknown): SkillPathCheck {
  const bad = (message: string): SkillPathCheck => ({ ok: false, code: "bad_path", message });
  if (typeof input !== "string") return bad("Give each path as text, for example references/guide.md.");
  // >>> WHY a raw-length check before NFC: normalising a megabyte of text costs time for a path
  // that can never be valid.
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
  const refused = pathKey.split("/").find(isRefusedSegment);
  if (refused !== undefined) {
    return bad(`"${refused}" is never kept in a skill (.git, node_modules, __pycache__, .venv, .env files and system files are left out).`);
  }
  return { ok: true, path: p, pathKey, segments };
}

/**
 * Should an import leave this path out? Returns the reason, or null to keep it.
 * Run on the RAW path (after `\` → `/`), before `checkSkillPath` — these are the things a folder on a
 * real disk or a `.zip` made by Finder or Explorer carries that are not part of the skill.
 */
export function ingestSkip(rawPath: string): string | null {
  const keys = rawPath.normalize("NFC").toLowerCase().split("/");
  for (const key of keys) {
    if (key === "__macosx" || key === ".ds_store" || key === "thumbs.db" || key === "desktop.ini" || key.startsWith("._")) {
      return "system file";
    }
    if (key === ".git") return "git data";
    if (key === "node_modules" || key === "__pycache__" || key === ".venv") return "installed packages";
    if (key === ".env" || key.startsWith(".env.")) return "environment file";
    if (key === SKILL_MARKER_FILE) return "install marker";
  }
  return null;
}

/**
 * A dropped folder or a `.zip` usually wraps the skill in one top folder (`my-skill/SKILL.md`).
 * Given every path that survived `ingestSkip`: when no `SKILL.md` sits at the top and ALL paths share
 * one first folder that holds a `SKILL.md`, return that folder name; otherwise "".
 */
export function wrapperFolder(paths: readonly string[]): string {
  if (paths.length === 0 || paths.includes("SKILL.md")) return "";
  const first = paths[0].split("/")[0];
  if (!first || !paths.every((p) => p.startsWith(first + "/"))) return "";
  return paths.includes(`${first}/SKILL.md`) ? first : "";
}

const TEXT_EXTENSIONS = new Set([
  "md", "markdown", "mdx", "txt", "rst", "adoc", "tex", "bib", "log", "diff", "patch",
  "json", "jsonl", "ndjson", "json5", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env",
  "csv", "tsv", "xml", "xsd", "xsl", "html", "htm", "css", "scss", "sass", "less", "svg",
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "vue", "svelte", "astro",
  "py", "pyi", "ipynb", "rb", "php", "pl", "pm", "lua", "r", "jl",
  "go", "rs", "java", "kt", "kts", "scala", "groovy", "gradle", "swift", "dart",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "vb", "m", "mm",
  "ex", "exs", "erl", "hs", "clj", "cljs", "elm", "ml", "nim", "zig",
  "sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd",
  "sql", "graphql", "gql", "proto", "thrift", "tf", "tfvars", "hcl", "nix",
  "j2", "jinja", "tmpl", "tpl", "mustache", "hbs", "ejs", "liquid",
  "dockerfile", "makefile", "mk", "cmake", "editorconfig", "gitignore", "gitattributes", "dockerignore", "npmrc",
]);
const TEXT_NAMES = new Set([
  "dockerfile", "makefile", "license", "licence", "notice", "readme", "changelog", "authors", "contributors",
  "copying", "procfile", "gemfile", "rakefile", "jenkinsfile", "vagrantfile", "brewfile", "justfile", "codeowners",
]);
const SCRIPT_EXTENSIONS = new Set([
  "sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd", "py", "rb", "pl", "php", "lua", "js", "mjs", "cjs", "ts",
]);

function extensionOf(path: string): { base: string; ext: string } {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = base.lastIndexOf(".");
  // `.gitignore` → ext "gitignore"; `Makefile` → ext ""
  return { base, ext: dot < 0 ? "" : base.slice(dot + 1) };
}

/**
 * Is this file treated as text (shown, searched, read by line, scanned)? Decided by NAME alone.
 * >>> WHY not by sniffing the bytes: the answer must be the same in the browser before upload, on
 * the server, and on a device that has not downloaded the file. A wrong guess costs little: a text
 * read of a file that is not valid UTF-8 is answered `not_text`.
 */
export function isTextPath(path: string): boolean {
  const { base, ext } = extensionOf(path);
  return ext === "" ? TEXT_NAMES.has(base) : TEXT_EXTENSIONS.has(ext);
}

/** Does this path count toward the `scripts` review flag? */
export function isScriptPath(path: string): boolean {
  return SCRIPT_EXTENSIONS.has(extensionOf(path).ext);
}

// ───────────────────────────────────────────────────────────────────────────── manifests

/**
 * Order two strings by Unicode code point (the same order their UTF-8 bytes sort in).
 * >>> WHY not the built-in `<`: JavaScript compares UTF-16 units, which puts an emoji before `～`
 * (U+FF5E). A client in another language sorts by bytes; this keeps one digest for all of them.
 */
export function compareCodePoints(a: string, b: string): number {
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

const SHA256_RE = /^[0-9a-f]{64}$/;

/** Is this a lower-case hex SHA-256? */
export function isSha256(v: unknown): v is string {
  return typeof v === "string" && SHA256_RE.test(v);
}

export type ManifestCheck =
  | { ok: true; files: SkillFile[]; bytes: number }
  | { ok: false; code: "bad_manifest" | "bad_path" | "too_large" | "too_many"; message: string; path?: string };

/**
 * Check the file list of a version and return it clean and sorted — what the server does before it
 * hands out one upload URL, and what a client may run first to fail early.
 * `maxBytes`: the per-version limit in force (`config.skills.maxBytes`).
 */
export function checkManifestFiles(input: unknown, maxBytes: number = SKILL_LIMITS.defaultSkillMb * MB): ManifestCheck {
  const bad = (message: string, path?: string): ManifestCheck => ({ ok: false, code: "bad_manifest", message, ...(path === undefined ? {} : { path }) });
  if (!Array.isArray(input)) return bad("Send the files as a list of {path, size, sha256}.");
  if (input.length === 0) return bad("A skill needs at least a SKILL.md.");
  if (input.length > SKILL_LIMITS.filesPerSkill) {
    return { ok: false, code: "too_many", message: SKILL_ERROR_TEXT.too_many };
  }
  const files: SkillFile[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const raw of input as unknown[]) {
    if (typeof raw !== "object" || raw === null) return bad("Each file is {path, size, sha256}.");
    const { path, size, sha256 } = raw as Record<string, unknown>;
    const p = checkSkillPath(path);
    if (!p.ok) return { ok: false, code: "bad_path", message: p.message, ...(typeof path === "string" && path.length <= 200 ? { path } : {}) };
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0) return bad("A file's size is a whole number of bytes.", p.path);
    if (size > SKILL_LIMITS.fileBytes) {
      return { ok: false, code: "too_large", message: `One file can be at most ${SKILL_LIMITS.fileBytes / MB} MB.`, path: p.path };
    }
    if (!isSha256(sha256)) return bad("A file's sha256 is 64 lower-case hex characters.", p.path);
    if (size === 0 && sha256 !== EMPTY_SHA256) return bad("An empty file has the SHA-256 of no bytes.", p.path);
    if (seen.has(p.pathKey)) return bad("Two files have the same path. Names that differ only in capital letters count as the same.", p.path);
    seen.add(p.pathKey);
    bytes += size;
    files.push({ path: p.path, size, sha256 });
  }
  // >>> WHY: `a` and `a/b` cannot both be files — one of them would have to be a folder on disk.
  for (const key of seen) {
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
      if (seen.has(key.slice(0, i))) return bad("A file and a folder cannot share one name.", key.slice(0, i));
    }
  }
  const md = files.find((f) => f.path === "SKILL.md");
  if (!md) {
    return bad(seen.has("skill.md")
      ? "The skill's main file must be named exactly SKILL.md (capital letters)."
      : "A skill needs a SKILL.md at its top level.");
  }
  if (md.size === 0) return bad("SKILL.md is empty.", "SKILL.md");
  if (md.size > SKILL_LIMITS.skillMdBytes) {
    return { ok: false, code: "too_large", message: `SKILL.md can be at most ${SKILL_LIMITS.skillMdBytes / KB} KB. Move detail into other files of the skill.`, path: "SKILL.md" };
  }
  if (bytes > maxBytes) {
    return { ok: false, code: "too_large", message: `One skill can hold at most ${Math.floor(maxBytes / MB).toLocaleString("en-US")} MB.` };
  }
  files.sort((a, b) => compareCodePoints(a.path, b.path));
  return { ok: true, files, bytes };
}

/**
 * The canonical bytes of a manifest: fixed key order, no whitespace, files sorted by path in code
 * point order. The version's digest is the SHA-256 of this string as UTF-8.
 * >>> RULE: `files` must already be clean (`checkManifestFiles`). This function sorts a copy, so a
 * caller cannot get a different digest by passing another order.
 */
export function canonicalManifest(name: string, files: readonly SkillFile[]): string {
  const sorted = [...files].sort((a, b) => compareCodePoints(a.path, b.path));
  const rows = sorted.map((f) => `{"path":${JSON.stringify(f.path)},"size":${f.size},"sha256":"${f.sha256}"}`);
  return `{"schema":"${MANIFEST_SCHEMA}","name":${JSON.stringify(name)},"files":[${rows.join(",")}]}`;
}

/** Read a stored manifest back, checking its shape. Throws `SkillError` on anything unexpected. */
export function parseManifest(text: string): SkillManifest {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw skillError("bad_manifest", "A stored file list is not valid JSON.");
  }
  const m = v as Partial<SkillManifest> | null;
  if (!m || m.schema !== MANIFEST_SCHEMA || typeof m.name !== "string" || !Array.isArray(m.files)) {
    throw skillError("bad_manifest", "A stored file list has an unknown shape.");
  }
  for (const f of m.files as unknown[]) {
    const e = f as Partial<SkillFile> | null;
    if (!e || typeof e.path !== "string" || typeof e.size !== "number" || !isSha256(e.sha256)) {
      throw skillError("bad_manifest", "A stored file list has an unknown shape.");
    }
  }
  return { schema: MANIFEST_SCHEMA, name: m.name, files: m.files as SkillFile[] };
}

/** What `to` adds, changes and removes against `from` (paths, each list sorted). */
export function diffFiles(from: readonly SkillFile[], to: readonly SkillFile[]): { added: string[]; changed: string[]; removed: string[] } {
  const before = new Map(from.map((f) => [f.path, f.sha256]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const f of to) {
    const was = before.get(f.path);
    if (was === undefined) added.push(f.path);
    else if (was !== f.sha256) changed.push(f.path);
    before.delete(f.path);
  }
  const removed = [...before.keys()];
  for (const list of [added, changed, removed]) list.sort(compareCodePoints);
  return { added, changed, removed };
}

// ───────────────────────────────────────────────────────────────────────────── bucket keys & ids

/** Where a file's bytes live: `skills/blobs/<first 2 hex>/<sha256>`. */
export function skillBlobKey(sha256: string): string {
  if (!isSha256(sha256)) throw skillError("bad_manifest", "A file's sha256 is 64 lower-case hex characters.");
  return `skills/blobs/${sha256.slice(0, 2)}/${sha256}`;
}

/** Where a version's file list lives: `skills/manifests/<digest>.json`. */
export function skillManifestKey(digest: string): string {
  if (!isSha256(digest)) throw skillError("bad_manifest", "A version digest is 64 lower-case hex characters.");
  return `skills/manifests/${digest}.json`;
}

/** An upload id: 20 to 40 URL-safe characters (the server makes it with nanoid). */
export const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{20,40}$/;

/** Everything one upload session staged: `skills/staging/<uploadId>/`. */
export function skillStagingPrefix(uploadId: string): string {
  if (!UPLOAD_ID_RE.test(uploadId)) throw skillError("no_upload");
  return `skills/staging/${uploadId}/`;
}

/**
 * Where a staged blob (or one part of it) waits for the commit.
 * `part` is 1-based; leave it out for a blob sent whole (a signed PUT, or a file of one part).
 */
export function skillStagingKey(uploadId: string, sha256: string, part?: number): string {
  if (!isSha256(sha256)) throw skillError("bad_manifest", "A file's sha256 is 64 lower-case hex characters.");
  if (part !== undefined && (!Number.isInteger(part) || part < 1 || part > 9_999)) {
    throw skillError("bad_request", "A part number is a whole number from 1.");
  }
  const tail = part === undefined ? "" : `.p${String(part).padStart(4, "0")}`;
  return `${skillStagingPrefix(uploadId)}${sha256}${tail}`;
}

/** The session's file list (it can pass the 500 KB document bound, so it is an object). */
export function skillStagingListKey(uploadId: string): string {
  return `${skillStagingPrefix(uploadId)}files.json`;
}

/** How many parts a file of `size` bytes is sent in through the app (an empty file: none). */
export function partsOf(size: number, partBytes: number = SKILL_LIMITS.partBytes): number {
  return size <= 0 ? 0 : Math.ceil(size / partBytes);
}

/** The document id of version `seq`: six digits, so ids sort in version order. */
export function seqId(seq: number): string {
  if (!Number.isInteger(seq) || seq < 1 || seq > SEQ_MAX) throw skillError("no_version");
  return String(seq).padStart(6, "0");
}

/**
 * A version label from the front matter (`metadata.version`, else `version`), or `v<seq>`.
 * Kept short and plain: it is shown in lists, written into the install marker and printed by the CLI.
 */
export function versionLabel(raw: unknown, seq: number): string {
  const s = typeof raw === "number" && Number.isFinite(raw) ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  return s !== "" && s.length <= SKILL_LIMITS.labelChars && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(s) ? s : `v${seq}`;
}

// ───────────────────────────────────────────────────────────────────────────── review & publish

/**
 * Does this SKILL.md run a shell command when it loads? Claude Code runs `` !`command` `` (inline)
 * and a fenced block opened with ```` ```! ```` before the model sees the skill.
 *
 * >>> WHY the inline form must follow the start of a line or white space: `assert!`…`` in a Rust
 * example, or "run it!" followed by a code span, is prose. Claude Code itself only treats `!` at a
 * word start as a command, so this matches what would really run.
 */
export function hasLoadCommand(markdown: string): boolean {
  return /(^|[\s(\[>])!`[^`\n]+`/m.test(markdown) || /^[ \t]{0,3}(```+|~~~+)!/m.test(markdown);
}

/**
 * Is a version published the moment it arrives? Only the OWNER's own upload with nothing to review.
 *
 * >>> RULE (the owner, 19 Dec 2026: "admin will approve the skill update request then it will
 * merge"): everything else is an update REQUEST that waits for the owner — what Claude or a device
 * sends with a token, and what a team member sends from the dashboard. A member's upload used to
 * publish at once like the owner's; a mistaken skill would then have reached every project's
 * Claude and every device with nobody having looked.
 */
export function publishesAtOnce(by: "you" | "ai", flags: readonly SkillFlag[], owner: boolean): boolean {
  return by === "you" && owner && !flags.some((f) => SKILL_FLAGS[f].blocks);
}

/** One line of the standard checks a version is held to. */
export interface SkillCheck {
  id: "skill-md" | SkillFlag | "note";
  label: string;
  /** false: the reviewer should look at this before publishing */
  ok: boolean;
  /** not ok AND it keeps the version out of "Update all": it is published singly, after a look */
  blocks: boolean;
  text: string;
}

const CHECK_PASS: Readonly<Record<SkillFlag, { label: string; pass: string }>> = {
  tools: { label: "Tools", pass: "Pre-approves no tool: Claude still asks before it uses one." },
  hooks: { label: "Hooks", pass: "Defines no hook." },
  commands: { label: "Commands on load", pass: "Runs nothing when the skill is loaded." },
  secret: { label: "Secrets", pass: "No file looks like it holds a key, token or password." },
  scripts: { label: "Scripts", pass: "Ships no script file." },
  noindex: { label: "Index", pass: "Has an index.md, or is small enough to need none." },
  links: { label: "Links", pass: "Every file SKILL.md and index.md link to is in the skill." },
};
const CHECK_ORDER: readonly SkillFlag[] = ["tools", "hooks", "commands", "secret", "scripts", "noindex", "links"];

/**
 * The standard checks of one version, as the reviewer and Claude are shown them: what was checked
 * when it arrived, each line passed or "look at this".
 *
 * >>> WHY a list and not only the flags: a flag says what is wrong. The owner approving a request
 * also needs to see what was checked and found fine, or "no flag" reads as "nothing was checked".
 * >>> RULE: nothing is decided here. The hard rules refused the version before it was stored
 * (`checkSkillMd`: a SKILL.md with a name and a description), and the flags were worked out then
 * (`versionFlags`). This only puts them in one order with one wording, for the page, the list and
 * the MCP answer, so the three cannot describe a version three ways.
 * `first`: the skill has no published version yet, so there is no change to describe.
 */
export function standardChecks(v: { flags: readonly SkillFlag[]; note?: string; missingLinks?: readonly string[] }, first: boolean): SkillCheck[] {
  const out: SkillCheck[] = [{ id: "skill-md", label: "SKILL.md", ok: true, blocks: false, text: "Has a name and a description Claude can load. A version without them is refused." }];
  for (const f of CHECK_ORDER) {
    const ok = !v.flags.includes(f);
    const named = f === "links" && v.missingLinks?.length ? ` Not found: ${v.missingLinks.slice(0, 5).join(", ")}${v.missingLinks.length > 5 ? ` and ${v.missingLinks.length - 5} more` : ""}.` : "";
    out.push({ id: f, label: CHECK_PASS[f].label, ok, blocks: !ok && SKILL_FLAGS[f].blocks, text: ok ? CHECK_PASS[f].pass : SKILL_FLAGS[f].text + named });
  }
  const said = Boolean(v.note?.trim());
  out.push({
    id: "note", label: "Note", ok: first || said, blocks: false,
    text: first ? "A new skill: there is no earlier version to compare it with." : said ? "The sender said what changed." : "Nothing says what changed or where it came from. Compare the files before publishing.",
  });
  return out;
}

/** Does a lite install leave this file in the cloud? */
export function liteSkips(file: SkillFile): boolean {
  return file.path !== "SKILL.md" && file.size > SKILL_LIMITS.liteFileBytes;
}

/** Clean a tag list for PATCH: lower-case, `a-z 0-9 -`, unique, bounded. Null when it is not valid. */
export function cleanTags(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length > SKILL_LIMITS.tagsMax) return null;
  const out: string[] = [];
  for (const t of input as unknown[]) {
    if (typeof t !== "string") return null;
    const tag = t.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(tag) || tag.length > SKILL_LIMITS.tagChars) return null;
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}
