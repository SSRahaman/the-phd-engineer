/**
 * The code map's shared contract: scopes, kinds, limits, row layouts and budgets.
 *
 * >>> RULE: this file is the single source of these values for the device (`phd map`, hooks, the
 * local MCP) and for the dashboard, which runs a generated copy of `engine/` (see README.md, "The
 * copy rule"). A change to anything that alters canonical output bumps `ENGINE_VERSION`, or the
 * server and an older agent would hash the same snapshot differently and every upload would be
 * refused as "changed by validation".
 * >>> RESTRICTION: pure. No file system, no network, no process access, no imports outside
 * `engine/`: the dashboard imports this file as it is.
 */

/** Bumped whenever canonical output changes (§10.4: a mismatch is a 409 before any hashing). */
export const ENGINE_VERSION = 1;

/** A scope is the whole linked checkout, or one app of a Frappe bench (§1). */
export const SCOPE_RE = /^(repo|app\.[a-z][a-z0-9_]{0,62})$/;

/** A clouddocs part key (cloud-docs §3): letters, digits, underscore, at most 40 chars. */
export const PART_RE = /^[a-z][a-z0-9_]{0,39}$/i;

/** A language id as `FileRecord.l` carries it (§4.1 ids are short lowercase words). */
export const LANG_RE = /^[a-z][a-z0-9_]{0,31}$/;

/** Object keys and blob ids. */
export const KEY_RE = /^[0-9a-f]{64}$/;
export const BLOB_RE = /^[0-9a-f]{40}$/;
export const COMMIT_RE = /^[0-9a-f]{40}$/;
/** ISO-8601 in UTC as `Date.prototype.toISOString` writes it (milliseconds optional). */
export const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;

const freeze = (a) => Object.freeze(a);

/** §2.2, exact. */
export const CODE_KINDS = freeze(["module", "namespace", "class", "interface", "trait", "struct", "enum", "type", "function", "method", "constructor", "field", "property", "constant", "variable", "macro", "component", "hook", "route", "page", "api", "doctype", "event", "ipc", "config"]);
/** The kinds a member reference (`x.name`) may resolve to; the kind rule of §5.2. */
export const MEMBER_KINDS = freeze(["method", "constructor", "field", "property"]);
/** Kinds that appear only in a record's `s` table, never as graph definitions (§2.7). */
export const STYLE_KINDS = freeze(["selector", "css_var", "keyframes", "layer", "utility", "token", "html_id", "custom_element"]);
export const KINDS = freeze({ code: CODE_KINDS, member: MEMBER_KINDS, style: STYLE_KINDS });

/**
 * How a reference found its definition (§5.2), strongest first. `local` makes no edge (a file's
 * use of its own definition); it appears only on refs-shard entries.
 */
export const HOW = freeze(["scip", "import", "string", "local", "dir", "unique", "name"]);
/** The `how` values an edge may carry. */
export const EDGE_HOW = freeze(HOW.filter((h) => h !== "local"));

/** `FileRecord.t`: who extracted the record (§2.1). `inline` is regex output awaiting tier 1. */
export const TIERS = freeze(["ts", "rx", "json", "scip", "inline"]);

/** §10.2 object kinds. */
export const OBJECT_KINDS = freeze(["manifest", "graph", "docs", "defs", "edges", "files", "refs"]);

/** Bits of a definition's `flags` (§2.1). */
export const FLAG = freeze({ EXPORTED: 1, MEMBER: 2, FRAMEWORK: 4, TRIMMED: 8 });

/**
 * Bits of a graph file row's `flags` (§10.2 leaves them open; see README.md "Choices").
 * GENERATED: a generated marker in the first lines or a generated/vendored path (lexical ×0.2).
 * STYLE: a style-only file (CSS, HTML, Tailwind config); never a ranking node (§2.7, §5.1).
 * CORE: definitions from a Frappe core app (§9.2); never a ranking node.
 */
export const FILE_FLAG = freeze({ GENERATED: 1, STYLE: 2, CORE: 4 });

/** Column positions, so no caller writes a bare `row[6]` (§2.1, §10.2). */
export const D = freeze({ NAME: 0, KIND: 1, LINE: 2, END: 3, SIG: 4, DOC: 5, PARENT: 6, FLAGS: 7, DOC_LINE: 8 });
export const S = freeze({ NAME: 0, KIND: 1, LINE: 2 });
export const R = freeze({ COUNT: 0, LINES: 1, MEMBER: 2 });
export const GF = freeze({ PATH: 0, LANG: 1, PART: 2, LINES: 3, DEFS: 4, RANK: 5, BLOB: 6, DOC: 7, FLAGS: 8 });
export const DR = freeze({ FILE: 0, NAME: 1, KIND: 2, LINE: 3, END: 4, SHORT: 5, PARENT: 6, FLAGS: 7, DOC_LINE: 8 });
export const ER = freeze({ FROM: 0, TO: 1, W: 2, TARGETS: 3, HOW: 4 });
export const RE = freeze({ PATH: 0, LINE: 1, ENCLOSING: 2, HOW: 3, TO: 4 });

/**
 * §10.5 (exact values), plus the per-record caps §2.1 states inline.
 * >>> RULE: `MAX_FILES` and `MAX_PARSE_SIZE` repeat `lib/index/walk.mjs`'s module-private
 * `MAX_PARSE_FILES` / `MAX_PARSE_SIZE`; `test/codemap-limits.test.mjs` reads that file and fails
 * when they drift.
 */
export const LIMITS = freeze({
  MAX_FILES: 30_000,
  MAX_PARSE_SIZE: 1_500_000,
  MAX_TREESITTER_SIZE: 1_000_000,
  MAX_DEFS: 400_000,
  MAX_DEFS_PER_FILE: 2_000,
  MAX_EDGES: 400_000,
  MAX_EDGE_TARGETS: 16,
  MAX_NAME_DEFINERS: 16,
  MAX_REF_NAMES_PER_FILE: 5_000,
  MAX_REF_LINES_PER_NAME: 20,
  MAX_REFS_PER_NAME: 200,
  MAX_IMPORTS: 500,
  MAX_EXT: 200,
  MAX_STYLES_PER_FILE: 2_000,
  MAX_DIRTY_PATHS: 500,
  MAX_NAME: 200,
  MAX_PATH: 512,
  MAX_SIG: 180,
  MAX_SHORT: 60,
  MAX_DOC: 160,
  MAX_HEADING: 120,
  MAX_BRANCH: 200,
  MAX_DOCS: 5_000,
  MAX_HEADINGS_PER_DOC: 200,
  MAX_HEADINGS: 50_000,
  MAX_OBJECT_BYTES: 6_000_000,
  MAX_CHUNK_BYTES: 4_000_000,
  MAX_CHUNK_ROWS: 50_000,
  MAX_RECORD_BYTES: 262_144,
  MAX_MANIFEST_KEYS: 1_024,
  MAX_SHARDS: 256,
  FILES_PER_SHARD: 200,
  REF_ENTRIES_PER_SHARD: 25_000,
  MAX_LANGS: 30,
  MAX_HISTORY: 3,
  MAX_BRANCHES: 20,
  MAX_SCOPES: 50,
});

/** §7.1. Chars per token is 3.0: map rows are paths and identifiers, not prose. */
export const BUDGETS = freeze({
  SESSION_CHARS: 4_000,
  SESSION_CHARS_MAX: 9_000,
  PROMPT_CHARS: 1_000,
  PROMPT_ROWS: 8,
  SUBAGENT_CHARS: 1_500,
  IMPACT_CHARS: 600,
  MAP_TOKENS_DEFAULT: 1_500,
  MAP_TOKENS_MIN: 256,
  MAP_TOKENS_MAX: 7_500,
  CHARS_PER_TOKEN: 3,
  MAP_HARD_CAP: 23_000,
  TOOL_CHARS: 20_000,
  /** Greedy fill stops after this many consecutive rows that do not fit (§7.1). */
  MISSES_BEFORE_STOP: 20,
});

/** §5.2 resolution ladder weights. `local` has none: it is a use, not an edge. */
export const W_RES = freeze({ scip: 1, import: 1, string: 1, dir: 0.5, unique: 0.5, name: 0.25 });
/** §5.2 multipliers. `SPECIFIC` is the softened prior; ×1.7 ships (§5.2 decision rule, M8). */
export const PRIOR = freeze({ SPECIFIC: 1.7, UNDERSCORE: 0.5, COMMON: 0.5, COMMON_FILES: 5, VERY_COMMON: 0.1, VERY_COMMON_FILES: 16, MEMBER: 0.5, SECOND_CLASS: 0.5 });

/** §6.1 */
export const PAGERANK = freeze({ DAMPING: 0.85, MAX_ITER: 100, TOLERANCE: 1e-6 });

/** §6.2 seed weights. */
export const SEED = freeze({ PATH: 50, NAME: 10, DIRTY: 1, TOUCHED: 1, RECENT_BASE: 0.7, RECENT_COMMITS: 5, PART: 0.3, FOCUS_TEXT: 5, FOCUS_TEXT_FILES: 10, SEED_FILE_SHARE: 0.1 });

/** §6.4 */
export const LEXICAL = freeze({
  K1: 1.2, B: 0.75,
  FIELD: Object.freeze({ name: 20, parent: 5, path: 3, sig: 2, doc: 1 }),
  EXACT_NAME: 3,
  KIND_BOOST: 1.2,
  BOOSTED_KINDS: Object.freeze(["class", "component", "route", "api", "doctype", "function"]),
  TEST_PENALTY: 0.3, EXAMPLE_PENALTY: 0.3, DTS_PENALTY: 0.7, GENERATED_PENALTY: 0.2,
  PER_FILE: 3,
});

/** The HTTP methods a framework route name may start with (§4.2, §15.3). */
export const ROUTE_METHODS = freeze(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "ANY"]);

export const isCodeKind = (k) => CODE_KINDS.includes(k);
export const isMemberKind = (k) => MEMBER_KINDS.includes(k);
export const isStyleKind = (k) => STYLE_KINDS.includes(k);
