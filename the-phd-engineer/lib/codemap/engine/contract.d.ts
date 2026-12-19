/**
 * Types of the code map's shared contract (§2.1, §10.2, §14.4). The values live in contract.mjs.
 * The dashboard takes these through its generated copy of `engine/` (see README.md).
 */

export const ENGINE_VERSION: number;
export const SCOPE_RE: RegExp;
export const PART_RE: RegExp;
export const LANG_RE: RegExp;
export const KEY_RE: RegExp;
export const BLOB_RE: RegExp;
export const COMMIT_RE: RegExp;
export const ISO_RE: RegExp;

export type CodeKind =
  | "module" | "namespace" | "class" | "interface" | "trait" | "struct" | "enum" | "type" | "function"
  | "method" | "constructor" | "field" | "property" | "constant" | "variable" | "macro" | "component"
  | "hook" | "route" | "page" | "api" | "doctype" | "event" | "ipc" | "config";
export type MemberKind = "method" | "constructor" | "field" | "property";
export type StyleKind = "selector" | "css_var" | "keyframes" | "layer" | "utility" | "token" | "html_id" | "custom_element";
export type How = "scip" | "import" | "string" | "local" | "dir" | "unique" | "name";
export type EdgeHow = Exclude<How, "local">;
export type Tier = "ts" | "rx" | "json" | "scip" | "inline";
export type ObjectKind = "manifest" | "graph" | "docs" | "defs" | "edges" | "files" | "refs";

export const CODE_KINDS: readonly CodeKind[];
export const MEMBER_KINDS: readonly MemberKind[];
export const STYLE_KINDS: readonly StyleKind[];
export const KINDS: Readonly<{ code: readonly CodeKind[]; member: readonly MemberKind[]; style: readonly StyleKind[] }>;
export const HOW: readonly How[];
export const EDGE_HOW: readonly EdgeHow[];
export const TIERS: readonly Tier[];
export const OBJECT_KINDS: readonly ObjectKind[];
export const FLAG: Readonly<{ EXPORTED: 1; MEMBER: 2; FRAMEWORK: 4; TRIMMED: 8 }>;
export const FILE_FLAG: Readonly<{ GENERATED: 1; STYLE: 2; CORE: 4 }>;
export const D: Readonly<Record<"NAME" | "KIND" | "LINE" | "END" | "SIG" | "DOC" | "PARENT" | "FLAGS" | "DOC_LINE", number>>;
export const S: Readonly<Record<"NAME" | "KIND" | "LINE", number>>;
export const R: Readonly<Record<"COUNT" | "LINES" | "MEMBER", number>>;
export const GF: Readonly<Record<"PATH" | "LANG" | "PART" | "LINES" | "DEFS" | "RANK" | "BLOB" | "DOC" | "FLAGS", number>>;
export const DR: Readonly<Record<"FILE" | "NAME" | "KIND" | "LINE" | "END" | "SHORT" | "PARENT" | "FLAGS" | "DOC_LINE", number>>;
export const ER: Readonly<Record<"FROM" | "TO" | "W" | "TARGETS" | "HOW", number>>;
export const RE: Readonly<Record<"PATH" | "LINE" | "ENCLOSING" | "HOW" | "TO", number>>;
export const LIMITS: Readonly<Record<string, number>>;
export const BUDGETS: Readonly<Record<string, number>>;
export const W_RES: Readonly<Record<EdgeHow, number>>;
export const PRIOR: Readonly<Record<string, number>>;
export const PAGERANK: Readonly<{ DAMPING: number; MAX_ITER: number; TOLERANCE: number }>;
export const SEED: Readonly<Record<string, number>>;
export const LEXICAL: Readonly<{ K1: number; B: number; FIELD: Readonly<Record<"name" | "parent" | "path" | "sig" | "doc", number>>; EXACT_NAME: number; KIND_BOOST: number; BOOSTED_KINDS: readonly string[]; TEST_PENALTY: number; EXAMPLE_PENALTY: number; DTS_PENALTY: number; GENERATED_PENALTY: number; PER_FILE: number }>;
export const ROUTE_METHODS: readonly string[];
export function isCodeKind(k: string): k is CodeKind;
export function isMemberKind(k: string): k is MemberKind;
export function isStyleKind(k: string): k is StyleKind;

// ---- §2.1 FileRecord --------------------------------------------------------------------------

/** [name, kind, line, end, sig, doc, parent, flags, docLine]; lines are 1-based. */
export type DefTuple = [string, CodeKind, number, number, string, string | null, number, number, number];
/** [name, kind, line] */
export type StyleTuple = [string, StyleKind, number];
/** name → [count, lines ≤ 20, member 0|1] */
export type RefsMap = Record<string, [number, number[], 0 | 1]>;

export interface FileDocRef { p: string; ln: number; h: string | null }

export interface FileRecord {
  p: string;
  l: string;
  t: Tier;
  n: number;
  b: string;
  pt: string | null;
  err: number;
  doc: FileDocRef | null;
  imp: string[];
  ext: string[];
  d: DefTuple[];
  s: StyleTuple[];
  /** Local records only; never in a `files` shard. */
  r?: RefsMap;
}

// ---- §10.2 objects ----------------------------------------------------------------------------

export interface ManifestObject {
  kind: "manifest";
  v: 1;
  scope: string;
  /** 40 hex, or null outside git. */
  commit: string | null;
  branch: string;
  /** How many paths are uncommitted (exact); `dirtyPaths` lists at most 500 of them. */
  dirty: number;
  dirtyPaths: string[];
  builtAt: string;
  agent: string;
  tiers: { ts: number; rx: number; json: number; scip: number };
  langs: Record<string, number>;
  counts: { files: number; defs: number; refs: number; edges: number; docs: number; styles: number };
  stats: { skipped: number; dropped: number; trimmed: number };
  engine: number;
  graph: string;
  docs: string[];
  defs: string[];
  edges: string[];
  /** `n` is the shard count (N_f / N_r); `keys` has exactly `n` entries, shard i at index i. */
  files: { n: number; keys: string[] };
  refs: { n: number; keys: string[] };
}

/** [path, lang, part | null, nLines, nDefs, rankMicro, blob, docIdx | -1, flags] */
export type GraphFileRow = [string, string, string | null, number, number, number, string, number, number];

export interface GraphObject {
  kind: "graph";
  v: 1;
  files: GraphFileRow[];
  parts: string[];
  docPaths: string[];
  /** [fileIdx, i]: changed in the i-th most recent commit (0–4). */
  recent: [number, number][];
}

/** [line, level, heading] */
export type HeadingTuple = [number, number, string];
export interface DocsObject { kind: "docs"; v: 1; part: number; docs: [number, HeadingTuple[]][] }

/** [fileIdx, name, kind, line, end, short, parentRow | -1, flags, docLine] */
export type DefRow = [number, string, CodeKind, number, number, string, number, number, number];
export interface DefsObject { kind: "defs"; v: 1; part: number; rows: DefRow[] }

/** [from, to, wMilli, defRows ≤ 16, how] */
export type EdgeRow = [number, number, number, number[], EdgeHow];
export interface EdgesObject { kind: "edges"; v: 1; part: number; rows: EdgeRow[] }

export interface FilesObject { kind: "files"; v: 1; shard: number; of: number; records: Record<string, FileRecord> }

/** [path, line, enclosingName | null, how, toPath | null] */
export type RefEntry = [string, number, string | null, How, string | null];
export interface RefsObject { kind: "refs"; v: 1; shard: number; of: number; names: Record<string, [number, RefEntry[]]> }

export type CodeMapObject = ManifestObject | GraphObject | DocsObject | DefsObject | EdgesObject | FilesObject | RefsObject;

// ---- §14.4 answers (format=json) --------------------------------------------------------------

export interface Header {
  project: string;
  scope: string;
  app: string | null;
  part: string | null;
  commit: string;
  branch: string;
  dirty: number;
  source: "local" | "uploaded";
  builtAt: string;
  device: string | null;
  note: string | null;
  files: number;
  defs: number;
}
export interface DocRef { path: string; line: number; heading: string | null }
export interface SymbolHit { path: string; line: number; end: number; kind: string; name: string; qualified: string; sig: string; doc: string | null; docRef: DocRef | null; usedBy: number; part: string | null; core?: string }
export interface SymbolAnswer {
  header: Header;
  stage: "exact" | "ci" | "prefix" | "substring";
  hits: SymbolHit[];
  more: { path: string; count: number }[];
  /** Added: when nothing of the asked kind matched, the definitions of other kinds that did (§11.3 "Kind miss"). */
  otherKinds?: { kind: string; path: string; line: number }[];
}
export interface RefsAnswer { header: Header; def: SymbolHit; total: number; byHow: Record<string, number>; files: { path: string; rows: { line: number; enclosing: string | null; how: string }[] }[]; more: number; also: SymbolHit[] }
export interface OutlineRow { line: number; end: number; kind: string; name: string; short: string; children: OutlineRow[] }
export interface Outline { header: Header; path: string; lang: string; lines: number; tier: string; doc: DocRef | null; imports: string[]; rows: OutlineRow[]; styles: { line: number; kind: string; name: string }[]; usedBy: { path: string; count: number; names: string[] }[]; tests: string[]; siblings: string[] }
export interface Related { header: Header; uses: { path: string; names: string[] }[]; usedBy: { path: string; names: string[]; count: number }[]; tests: string[]; siblings: string[]; close: string[]; docs: string[] }
export interface MapAnswer { header: Header; files: { path: string; doc: string | null; rows: { line: number; end: number; kind: string; short: string }[] }[]; more: number; text: string }
