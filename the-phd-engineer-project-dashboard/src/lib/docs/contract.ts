/**
 * The cloud-docs CONTRACT — the one file every side of "Docs" agrees on.
 *
 * Who reads it:
 *  - the dashboard backend: `src/lib/docs/*` (paths, content, service, scaffold, memory, …) and the
 *    routes under `src/app/api/projects/[id]/docs/`, `parts/`, `agent/`, `skill/`, `mcp/`;
 *  - the dashboard UI: `src/components/docs/*` imports the TYPES and the shape helpers from here;
 *  - the agent (`the-phd-engineer/lib/claudePaths.mjs`) keeps a hand copy of the `.claude` shape rules
 *    and proves it matches by running `test/fixtures/docs-paths.json`.
 *
 * >>> RESTRICTION: this file imports NOTHING — not `server-only`, not node:*, not another module.
 * A client component imports it, the agent copies it line for line, and the tests load it bare.
 * Anything that needs crypto, a store or the network belongs in `service.ts` & co., not here.
 *
 * >>> RULE: frozen. Three groups build against it at once (backend, UI, agent). A change here is
 * agreed by all of them first; adding an optional field is the only change that needs no meeting.
 *
 * >>> RULE: sizes are DECIMAL (1 MB = 1,000,000 bytes), the same unit `lib/auth/policy.ts` uses for
 * the request body limits — so "2 MB" means the same number on both sides of a request.
 */

// ───────────────────────────────────────────────────────────────────────────── units & limits

export const KB = 1_000;
export const MB = 1_000_000;

/** The environment variable that sets the per-project byte quota (in MB). Read by `config.ts`. */
export const DOCS_QUOTA_ENV = "PHD_DOCS_QUOTA_MB";

/**
 * Every number the docs feature enforces (SPEC §2.2, plus the bounds the other sections name).
 * The error code a limit produces is in the comment; the status comes from `DOC_ERROR_STATUS`.
 */
export const LIMITS = {
  /** text sent as JSON (PUT file, MCP write) — 413 too_large */
  textBytes: 2 * MB,
  /** a raw upload — 413 too_large. >>> RULE: equals MAX_UPLOAD_BODY in lib/auth/policy.ts (a test checks). */
  uploadBytes: 32 * MB,
  /** one managed `.claude` file — 413 too_large */
  claudeFileBytes: 256 * KB,
  /**
   * one `SKILL.md` — 413 too_large.
   * >>> WHY 128,000 and not 131,072: Claude Code skips a SKILL.md "over 128 KB". Decimal is the
   * smaller reading, so a file we accept is loaded whichever unit Claude Code means.
   */
  skillMdBytes: 128 * KB,
  /** all managed `.claude` files of ONE scope together — 413 claude_quota */
  claudeScopeBytes: 2 * MB,
  /** files per project — 413 quota */
  filesPerProject: 10_000,
  /** default for `config.docs.quotaMb` (env PHD_DOCS_QUOTA_MB); current versions only — 413 quota */
  defaultQuotaMb: 2048,
  /** version rows kept per file; older ones are pruned in the same write */
  versionsKept: 20,
  /** nodes one folder move or delete may touch — 413 too_many */
  folderOpNodes: 2_000,
  /** files per batch inside a folder move/delete (each chunk is one rows.write) */
  folderChunk: 120,
  /** path bounds — 400 bad_path. Lengths are JavaScript string lengths (UTF-16 units). */
  pathChars: 512,
  pathSegments: 16,
  segmentChars: 120,
  /** PATCH edits — 400 bad_edit */
  editsMin: 1,
  editsMax: 50,
  oldTextMin: 1,
  oldTextMax: 100_000,
  /** a version note */
  noteChars: 200,
  /** search — 400 bad_query / 429 rate_limited */
  searchQueryMin: 2,
  searchQueryMax: 200,
  searchHits: 100,
  searchFiles: 2_000,
  searchBytes: 50 * MB,
  searchPerMinute: 30,
  /** GET /docs returns at most this many nodes, then `truncated: true` */
  treeNodes: 5_000,
  /** GET /docs/manifest stops inlining `content` once the response's content reaches this */
  manifestContentBytes: 8 * MB,
  /** GET /docs/export of a folder: at most this many markdown files as tabs — 413 too_many */
  exportTabs: 50,
  /** DocsPolicy bounds — 400 bad_policy */
  keepInRepoMax: 50,
  policyGlobChars: 200,
  movedMax: 2_000,
  /** PUT /parts {candidates} — 400 bad_part */
  partCandidatesMax: 30,
  partKeyChars: 40,
  /** the generated memory index (MEMORY.md) */
  memoryIndexLines: 200,
  memoryIndexBytes: 24 * KB,
  /** SKILL.md front matter `description` */
  skillDescriptionChars: 1_024,
  /** briefing `docs.conflicts` lists at most this many paths under _conflicts/ */
  briefConflicts: 20,
  /** MCP text output bounds (SPEC §6.1) */
  mcpTreeLines: 400,
  mcpReadLines: 2_000,
  mcpReadChars: 60_000,
  mcpImageBytes: 1 * MB,
} as const;

// ───────────────────────────────────────────────────────────────────────────── policy & parts

/** A sub-project ("part"): a folder with its own `.claude`, SOP steps and docs (SPEC §3). */
export interface Part {
  /** `^[a-z][a-z0-9_]*$` (case-insensitive), <= 40 chars, unique per project; = `app_ref` everywhere */
  key: string;
  /** a clean docs path (never "", never containing `.claude`, `.phd` or `node_modules`) */
  path: string;
  framework: string;
  source: "confirmed" | "bench";
  /** a core Frappe bench app: resolvable for SOP, but it gets no `.claude` scaffold and is never synced */
  readOnly: boolean;
}

/** A part the agent detected from a manifest; a person confirms it (PUT /parts {confirm}). */
export interface PartCandidate {
  path: string;
  framework: string;
  /** the manifest that gave it away, e.g. `frontend/package.json` */
  manifest: string;
  key: string;
}

export interface DocsPolicy {
  /** default "cloud"; "repo" turns the agent's docs guard off (the docs tools still work) */
  mode: "cloud" | "repo";
  /** extra globs kept in git, on top of the agent's built-in keep list; <= 50, each <= 200 chars */
  keepInRepo: string[];
  /** default true: the `.claude` mirrors are committed */
  claudeInGit: boolean;
  /** paths/globs migrated out of git; the guard denies re-adding them (<= 2,000) */
  moved: string[];
}

/** A fresh default policy. A function, not a shared object, so no caller can mutate the defaults. */
export function defaultDocsPolicy(): DocsPolicy {
  return { mode: "cloud", keepInRepo: [], claudeInGit: true, moved: [] };
}

/** PUT /docs/policy body. */
export interface DocsPolicyPatch {
  mode?: DocsPolicy["mode"];
  keepInRepo?: string[];
  claudeInGit?: boolean;
  movedAdd?: string[];
  movedRemove?: string[];
}

/**
 * Is this a glob the policy may hold? (SPEC §9.6: <= 200 chars, the set `[A-Za-z0-9._\-/*?@+ ]`,
 * no `..`, not starting with `/`.) The server refuses others with 400 bad_policy; the UI uses the
 * same function to grey out the Add button.
 */
export function isPolicyGlob(glob: unknown): glob is string {
  return typeof glob === "string"
    && glob.length >= 1 && glob.length <= LIMITS.policyGlobChars
    && /^[A-Za-z0-9._\-/*?@+ ]+$/.test(glob)
    && !glob.includes("..")
    && !glob.startsWith("/");
}

// ───────────────────────────────────────────────────────────────────────────── the wire (SPEC §5)

export type DocKind = "file" | "folder";

/** One file or folder as the API returns it (GET /docs, and `node` in every write result). */
export interface DocNode {
  /** NFC display path relative to the docs root, e.g. `frontend/docs/API.md` */
  path: string;
  kind: DocKind;
  /** the last segment */
  name: string;
  /** files only (folders have no version on the wire) */
  version?: number;
  size?: number;
  contentType?: string;
  sha256?: string;
  isText?: boolean;
  /** `MEMORY.md` and the generated cloud skill — writes give 409 generated */
  generated?: boolean;
  /** a scope's `.claude` scaffold — move/delete give 409 protected */
  protected?: boolean;
  /** text files: the first `# ` heading, else the first 160 characters, one line */
  summary?: string;
  updatedAt: string;
  /** a person's name, or `Claude (<device name>)` */
  updatedBy: string;
}

export type DocVersionOp = "write" | "move" | "delete" | "restore";

/** One saved change to a file (GET /docs/history, newest first). */
export interface DocVersion {
  v: number;
  op: DocVersionOp;
  sha256: string;
  size: number;
  /** <= 200 chars; a move says `moved from <old path>`, a restore `restored version N` */
  note: string | null;
  by: string;
  device: string | null;
  at: string;
}

export interface DocHistory {
  path: string;
  fileUid: string;
  versions: DocVersion[];
}

/** A scope: the root (`key: ""`, label "Whole project") or one confirmed, writable part. */
export interface DocScope {
  key: string;
  path: string;
  label: string;
}

export const ROOT_SCOPE_LABEL = "Whole project";

export interface DocTotals {
  files: number;
  bytes: number;
  quotaFiles: number;
  quotaBytes: number;
}

/** GET /docs */
export interface DocsList {
  rev: number;
  claudeRev: number;
  totals: DocTotals;
  scopes: DocScope[];
  nodes: DocNode[];
  truncated: boolean;
}

interface DocFileBase {
  path: string;
  version: number;
  sha256: string;
  size: number;
  contentType: string;
  /** set when an older version was asked for: the version the file is at now */
  versionOf?: number;
}
/** GET /docs/file — a text file */
export interface DocFileText extends DocFileBase {
  isText: true;
  content: string;
  /** present when `from`/`to` were given (1-based, inclusive) */
  lines?: { from: number; to: number; total: number };
}
/** GET /docs/file — anything else: fetch the bytes from `rawUrl` */
export interface DocFileBinary extends DocFileBase {
  isText: false;
  rawUrl: string;
}
export type DocFile = DocFileText | DocFileBinary;

/** PUT /docs/file */
export interface DocWriteBody {
  path: string;
  content: string;
  /** 0 or absent = create. The string "current" is NOT accepted over HTTP. */
  baseVersion?: number;
  note?: string;
}

export interface DocEdit {
  oldText: string;
  newText: string;
  replaceAll?: boolean;
}
/** PATCH /docs/file */
export interface DocEditBody {
  path: string;
  edits: DocEdit[];
  baseVersion?: number;
  note?: string;
}

/** The answer to every write: PUT/PATCH file, upload, history restore. */
export interface WriteResult {
  node: DocNode;
  created: boolean;
  /** the bytes equal the current version: nothing was written and no version used */
  unchanged?: true;
  /** a scope CLAUDE.md: the dashboard rewrote the managed block — `content` is the final text */
  normalized?: true;
  content?: string;
  /** e.g. "looks like a credential at line 3" for a doc outside `.claude` */
  warnings?: string[];
}

/** POST /docs/folder */
export interface FolderResult {
  node: DocNode;
  created: boolean;
}
/** POST /docs/move */
export interface DocMoveBody {
  from: string;
  to: string;
  baseVersion?: number;
}
export interface MoveResult {
  moved: number;
  to: string;
}
/** DELETE /docs/file */
export interface DeleteResult {
  trashId: string;
  deleted: number;
}

export type DocSearchMode = "name" | "content";
export interface DocSearchHit {
  path: string;
  /** content search only: the 1-based line of the hit */
  line?: number;
  /** the line clipped to 200 characters around the match */
  preview: string;
}
/** GET /docs/search */
export interface DocSearchResult {
  hits: DocSearchHit[];
  truncated: boolean;
}

/** One file in GET /docs/manifest. */
export interface ManifestFile {
  path: string;
  version: number;
  sha256: string;
  size: number;
  generated: boolean;
  protected: boolean;
  /** version 1 was written by the scaffold and never changed (the agent may adopt a local file) */
  scaffold?: true;
  /** area=claude: up to the last 20 version shas (a stale local copy is one of these) */
  pastShas?: string[];
  /** area=claude & content=1: the text; left out once the response's content reaches 8 MB */
  content?: string;
}

/** GET /docs/manifest */
export interface Manifest {
  rev: number;
  claudeRev: number;
  policy: DocsPolicy;
  parts: Part[];
  scopes: { key: string; path: string }[];
  files: ManifestFile[];
  /** per scope key ("" = root): the SOP file the agent writes to `<scope>/.phd/SOP.md` */
  sops: Record<string, { hash: string; markdown: string }>;
}

/** GET /parts and the answer to PUT /parts */
export interface PartsState {
  parts: Part[];
  candidates: PartCandidate[];
  detectedAt: string | null;
  device: string | null;
}
/** PUT /parts: the agent reports candidates, or a person confirms/removes. */
export type PartsPutBody =
  | { candidates: PartCandidate[] }
  | { confirm: { key: string; path: string; framework: string }[]; remove?: string[] };

/** `docs` in GET /api/agent/briefing */
export interface BriefingDocs {
  enabled: true;
  mode: DocsPolicy["mode"];
  claudeRev: number;
  rev: number;
  parts: Part[];
  policy: DocsPolicy;
  /** paths under _conflicts/, at most 20 */
  conflicts: string[];
}

// ───────────────────────────────────────────────────────────────────────────── errors (SPEC §5)

/**
 * Every `code` a docs, parts or skill route can answer with. The wire shape is
 * `{error, code, ...extra}` (`DocErrorBody`).
 *
 * >>> WHY bad_request, bad_query and rate_limited exist although §5 names no code for them: §5 says
 * every error carries a code, and a malformed body, a too-short search and the search rate limit
 * (§2.2) are errors too. One name each, so the UI can map every failure to a toast.
 */
export type DocErrorCode =
  | "bad_path" | "reserved" | "claude_path" | "bad_edit" | "bad_request" | "bad_query"
  | "sha_mismatch" | "bad_policy" | "bad_part"
  | "not_found" | "moved" | "no_version"
  | "exists" | "parent_is_file" | "version_conflict" | "generated" | "protected"
  | "gone"
  | "too_large" | "quota" | "claude_quota" | "too_many"
  | "not_text"
  | "claude_content" | "edit_no_match" | "edit_ambiguous"
  | "rate_limited"
  | "partial";

/** The HTTP status each code is sent with. */
export const DOC_ERROR_STATUS: Readonly<Record<DocErrorCode, number>> = {
  bad_path: 400, reserved: 400, claude_path: 400, bad_edit: 400, bad_request: 400, bad_query: 400,
  sha_mismatch: 400, bad_policy: 400, bad_part: 400,
  not_found: 404, moved: 404, no_version: 404,
  exists: 409, parent_is_file: 409, version_conflict: 409, generated: 409, protected: 409,
  gone: 410,
  too_large: 413, quota: 413, claude_quota: 413, too_many: 413,
  not_text: 415,
  claude_content: 422, edit_no_match: 422, edit_ambiguous: 422,
  rate_limited: 429,
  partial: 500,
};

/** The exact refusal for a `.claude` path that is not one of the kept shapes (SPEC §2.3 rule 6). */
export const CLAUDE_PATH_MESSAGE =
  "Only CLAUDE.md, memory/ and skills/ are kept in the cloud. settings.json, commands/ and agents/ stay in the repository.";

/** The exact refusal for a write to a generated file (SPEC §4.1). */
export const GENERATED_MESSAGE = "This file is generated by the dashboard";

/**
 * A plain-language default message per code — the route may say something more specific, and the
 * UI shows this when it has nothing better.
 */
export const DOC_ERROR_TEXT: Readonly<Record<DocErrorCode, string>> = {
  bad_path: "That path is not allowed. Use / between folders and ordinary characters in names.",
  reserved: "That name is kept in the repository and never in the cloud docs (.git, .phd, node_modules, .phd.json, .mcp.json, .env files).",
  claude_path: CLAUDE_PATH_MESSAGE,
  bad_edit: `Each edit needs the exact text to find (1 to ${LIMITS.oldTextMax.toLocaleString("en-US")} characters) and its replacement. Send 1 to ${LIMITS.editsMax} edits.`,
  bad_request: "The request is missing something it needs, or a value has the wrong type.",
  bad_query: `Search for ${LIMITS.searchQueryMin} to ${LIMITS.searchQueryMax} characters.`,
  sha_mismatch: "The file arrived damaged (its checksum did not match). Upload it again.",
  bad_policy: "That docs setting is not valid.",
  bad_part: "That sub-project is not valid. Check its key and folder, and that neither is used twice.",
  not_found: "There is no doc at that path.",
  moved: "That doc was moved.",
  no_version: "That version of the doc is no longer kept.",
  exists: "Something already exists at that path. Names that differ only in capital letters count as the same name.",
  parent_is_file: "A file cannot hold other files. Put it in a folder instead.",
  version_conflict: "Someone changed this doc after you opened it. Read it again, then save.",
  generated: GENERATED_MESSAGE,
  protected: "This is part of a .claude folder the dashboard keeps for every scope. It cannot be moved or deleted.",
  gone: "This old address is gone. Docs are files now.",
  too_large: "That file is too big.",
  quota: "This project's docs are full. Delete files you no longer need and empty the bin, or ask an admin to raise the limit.",
  claude_quota: `The .claude files of one scope may hold ${LIMITS.claudeScopeBytes / MB} MB in total. Remove something first.`,
  too_many: `That holds more than ${LIMITS.folderOpNodes.toLocaleString("en-US")} items. Do it in smaller parts.`,
  not_text: "That file is not text, so it cannot be changed here.",
  claude_content: "This .claude file was not saved. The reasons say what to change.",
  edit_no_match: "An edit's text was not found in the doc. Read the doc again and copy the text exactly.",
  edit_ambiguous: "An edit's text appears more than once. Add more of the surrounding text, or set replaceAll.",
  rate_limited: "Too many searches in one minute. Wait a moment, then try again.",
  partial: "Only part of the change was made. Run it again to finish.",
};

/** What `current` holds in a 409 version_conflict (`null` when the target did not exist). */
export interface ConflictCurrent {
  version: number;
  sha256: string;
  updatedBy: string;
  updatedAt: string;
}

/** The extra fields an error may carry next to `error` and `code`. */
export interface DocErrorExtra {
  /** version_conflict */
  current?: ConflictCurrent | null;
  /** version_conflict on an existing file without a base: "pass baseVersion" */
  code_hint?: string;
  /** moved: where the file is now */
  to?: string;
  /** edit_no_match / edit_ambiguous: which edit (0-based) */
  index?: number;
  /** edit_ambiguous: how many times its text occurs */
  count?: number;
  /** claude_content: every reason the content was refused */
  reasons?: string[];
  /** partial (move): how many moved and how many are left */
  moved?: number;
  remaining?: number;
}

/** The JSON body of every docs error. */
export interface DocErrorBody extends DocErrorExtra {
  error: string;
  code: DocErrorCode;
}

/**
 * The error every docs module throws; a route turns it into `json(e.body(), e.status)`.
 * Constructed as `new DocError(status, code, message?, extra?)` (status first, as SPEC §2.3 writes it).
 */
export class DocError extends Error {
  readonly status: number;
  readonly code: DocErrorCode;
  readonly extra: DocErrorExtra;
  constructor(status: number, code: DocErrorCode, message?: string, extra: DocErrorExtra = {}) {
    super(message ?? DOC_ERROR_TEXT[code]);
    this.name = "DocError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
  body(): DocErrorBody {
    return { ...this.extra, error: this.message, code: this.code };
  }
}

/** Build a DocError with the code's usual status. */
export function docError(code: DocErrorCode, message?: string, extra?: DocErrorExtra): DocError {
  return new DocError(DOC_ERROR_STATUS[code], code, message, extra);
}

// ───────────────────────────────────────────────────────────────────────────── managed .claude shapes (SPEC §2.3 rule 6, §4.1)

/** The only top-level folder exempt from the `.claude` shape rule: conflict copies land here (§9.3). */
export const CONFLICTS_DIR = "_conflicts";

/** `.claude/skills/<skill>/` — a skill folder name (checked on the lower-cased path). */
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** User skills may not take these names; the dashboard's own generated skill is the one exception. */
export const RESERVED_SKILL_NAMES: readonly string[] = ["the-phd-engineer", "the-phd-engineer-cloud"];

/** The slim skill the dashboard writes at the root scope (rewritten when the bundle version changes). */
export const GENERATED_SKILL_PATH = ".claude/skills/the-phd-engineer-cloud/SKILL.md";

/** Inside `skills/` only these extensions are kept (SPEC §4.4 rule 1). */
export const SKILL_FILE_EXTENSIONS: readonly string[] = [
  "md", "txt", "json", "yaml", "yml", "toml", "csv", "tsv", "xml", "py", "js", "mjs", "cjs", "ts", "sh", "sql",
];

/**
 * The scopes a helper should know about. Accepts what each caller already holds: the manifest's or
 * the list's `scopes` (`{key, path}`), `Part[]` (read-only parts are skipped — they have no `.claude`),
 * or plain paths.
 *
 * >>> RULE: the root ("") is ALWAYS a scope; callers need not list it.
 */
export type ScopeList = readonly (string | { path: string; readOnly?: boolean })[];

/** The comparison key of a path: NFC, lower-cased (SPEC §2.1 `path_key`). Never locale-aware. */
export function pathKeyOf(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** key → the path as the caller spelled it ("" → ""). */
function scopeIndex(scopes: ScopeList): Map<string, string> {
  const out = new Map<string, string>([["", ""]]);
  for (const s of scopes) {
    const path = typeof s === "string" ? s : s && !s.readOnly ? s.path : null;
    if (typeof path !== "string") continue;
    const clean = path.replace(/^\/+|\/+$/g, "");
    out.set(pathKeyOf(clean), clean);
  }
  return out;
}

/**
 * Where a path sits relative to the scopes: the scope whose `.claude` folder holds it (by the FIRST
 * `.claude` segment), and the lower-cased segments after `.claude`. Null when the path has no
 * `.claude` segment or the folder before it is not a scope.
 */
function locate(path: string, scopes: ScopeList): { scope: string; rest: string[] } | null {
  const segs = pathKeyOf(path).split("/");
  const at = segs.indexOf(".claude");
  if (at < 0) return null;
  const scope = scopeIndex(scopes).get(segs.slice(0, at).join("/"));
  if (scope === undefined) return null;
  return { scope, rest: segs.slice(at + 1) };
}

/** Does any segment of the path equal `.claude` (any case)? Writes that do bump `claude_rev`. */
export function hasClaudeSegment(path: string): boolean {
  return pathKeyOf(path).split("/").includes(".claude");
}

/**
 * The scope whose `.claude` folder is this path or holds it — `""` for the root, the part's path for
 * a part — or `null` when the path is not inside any scope's `.claude`. It says nothing about whether
 * the SHAPE is kept; that is `isManagedClaudePath`.
 *
 * >>> RESTRICTION: the root scope is `""`, which is falsy. Test the result with `!== null`.
 */
export function scopeOf(path: string, scopes: ScopeList): string | null {
  return locate(path, scopes)?.scope ?? null;
}

/**
 * Is this one of the `.claude` shapes the cloud keeps (SPEC §2.3 rule 6)? Case-insensitive.
 *   files:   <scope>/.claude/CLAUDE.md
 *            <scope>/.claude/memory/<name>.md            (flat)
 *            <scope>/.claude/skills/<skill>/<…>           (<skill> matches SKILL_NAME_RE)
 *   folders: <scope>/.claude, <scope>/.claude/memory, <scope>/.claude/skills,
 *            <scope>/.claude/skills/<skill>[/<…>]         (folders inside a skill, e.g. references/)
 * `<scope>` is the root or a confirmed part that is not read-only.
 *
 * >>> RULE: exactly one `.claude` segment. `.claude/skills/x/.claude/…` is refused, so a skill can
 * never smuggle a second, nested `.claude` folder into a checkout.
 */
export function isManagedClaudePath(path: string, scopes: ScopeList, kind: DocKind = "file"): boolean {
  const at = locate(path, scopes);
  if (!at) return false;
  const r = at.rest;
  if (r.includes(".claude") || r.includes("")) return false;
  if (kind === "folder") {
    if (r.length === 0) return true;
    if (r.length === 1) return r[0] === "memory" || r[0] === "skills";
    return r[0] === "skills" && SKILL_NAME_RE.test(r[1]);
  }
  if (r.length === 1) return r[0] === "claude.md";
  if (r[0] === "memory") return r.length === 2 && r[1].length > ".md".length && r[1].endsWith(".md");
  if (r[0] === "skills") return r.length >= 3 && SKILL_NAME_RE.test(r[1]);
  return false;
}

/**
 * Written only by the dashboard — a write gives 409 generated: every scope's `memory/MEMORY.md`, and
 * the root's generated skill (`GENERATED_SKILL_PATH`).
 */
export function isGenerated(path: string, scopes: ScopeList): boolean {
  const at = locate(path, scopes);
  if (!at) return false;
  const r = at.rest.join("/");
  return r === "memory/memory.md" || (at.scope === "" && pathKeyOf(path) === GENERATED_SKILL_KEY);
}
const GENERATED_SKILL_KEY = GENERATED_SKILL_PATH.toLowerCase();
const GENERATED_SKILL_DIR_KEY = GENERATED_SKILL_KEY.slice(0, GENERATED_SKILL_KEY.lastIndexOf("/"));

/**
 * The scaffold every scope keeps — move and delete give 409 protected (SPEC §4.1): the scope's
 * `.claude` folder, `CLAUDE.md`, `memory/`, `memory/MEMORY.md`, `skills/`; at the root also the
 * generated skill folder and its `SKILL.md`. A part that is removed loses this protection, so its
 * files can be moved out or deleted.
 */
export function isProtected(path: string, scopes: ScopeList): boolean {
  const at = locate(path, scopes);
  if (!at) return false;
  const r = at.rest.join("/");
  if (r === "" || r === "claude.md" || r === "memory" || r === "memory/memory.md" || r === "skills") return true;
  const key = pathKeyOf(path);
  return at.scope === "" && (key === GENERATED_SKILL_DIR_KEY || key === GENERATED_SKILL_KEY);
}

/**
 * Is the node protected, or is it a folder that HOLDS a protected node (e.g. `frontend/`, which
 * holds `frontend/.claude`)? A folder move or delete checks this.
 *
 * >>> WHY: "never delete a .claude folder" would mean nothing if deleting its parent folder were
 * allowed — the whole scaffold would go to the bin with it.
 */
export function holdsProtected(path: string, scopes: ScopeList): boolean {
  if (isProtected(path, scopes)) return true;
  const key = pathKeyOf(path).replace(/\/+$/, "");
  if (key === "") return true;
  for (const scope of scopeIndex(scopes).keys()) {
    const claudeDir = scope ? `${scope}/.claude` : ".claude";
    if (claudeDir.startsWith(key + "/")) return true;
  }
  return false;
}

/** The size cap of one managed `.claude` file: 128 KB for a `SKILL.md`, else 256 KB. */
export function claudeFileMaxBytes(path: string): number {
  const name = pathKeyOf(path).split("/").pop() ?? "";
  return name === "skill.md" ? LIMITS.skillMdBytes : LIMITS.claudeFileBytes;
}

// ───────────────────────────────────────────────────────────────────────────── managed markers (SPEC §4.2, §14.3 item 5)

/** The first line of the dashboard's managed block in every scope `.claude/CLAUDE.md` (exact). */
export const BLOCK_BEGIN =
  "<!-- phd:cloud:begin — managed by The PhD Engineer dashboard; rewritten on every save. Edit below the end marker. -->";
/** Matches a begin line, whatever text follows the marker (older wording included). No `g` flag. */
export const BLOCK_BEGIN_RE = /<!-- phd:cloud:begin\b[^\n]*-->/;
/** The last line of the managed block (exact). */
export const BLOCK_END = "<!-- phd:cloud:end -->";

/**
 * A FRESH global regex matching one whole managed block plus its line end — for "remove every block".
 *
 * >>> WHY a function and not a shared constant: a `g` regex carries `lastIndex` between calls, so a
 * shared one gives a different answer the second time it is used with `test`/`exec`.
 * >>> WHY `\r?\n` (SPEC §4.2 writes `\n`): a Windows checkout with autocrlf turns the mirror into
 * CRLF. With `\n` only, a CRLF block is never matched, so every save would stack one more block on
 * top. On LF text the two regexes match exactly the same.
 */
export function managedBlockRe(): RegExp {
  return /<!-- phd:cloud:begin\b[^\n]*-->\r?\n[\s\S]*?<!-- phd:cloud:end -->(?:\r?\n)?/g;
}

/**
 * Every marker phd and the dashboard put into a project's files (SPEC §14.3 item 5). The agent owns
 * the `part`, `agent`, `settingsHook` and `managedFlag` ones; they are listed here so both sides
 * can find each other's.
 */
export const MARKERS = {
  /** the dashboard's block in `<scope>/.claude/CLAUDE.md` */
  cloudBegin: "phd:cloud:begin",
  cloudEnd: "phd:cloud:end",
  /** phd's shim in `<part>/CLAUDE.md` that imports `.claude/CLAUDE.md` */
  partBegin: "phd:part:begin",
  partEnd: "phd:part:end",
  /** phd's older SOP block in the root `CLAUDE.md` (removed once the cloud block exists) */
  agentBegin: "phd:begin",
  agentEnd: "phd:end",
  /** the comment that marks phd's hook entries in `.claude/settings.json` */
  settingsHook: "# phd-cloud",
  /** the argument that marks phd's hook commands in Claude Code settings */
  managedFlag: "--phd-managed",
} as const;
