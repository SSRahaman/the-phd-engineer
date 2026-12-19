/**
 * Types of the code-map engine's public API (`index.mjs`). The dashboard imports the `.mjs` files
 * from TypeScript (`allowJs`) and takes its types from here; the shapes are in contract.d.ts.
 */
import type {
  CodeMapObject, DefTuple, FileRecord, Header, ManifestObject, MapAnswer, Outline, RefsAnswer, Related, SymbolAnswer, SymbolHit,
} from "./contract";

export * from "./contract";

// ---- canonical.mjs -----------------------------------------------------------------------------
export class CanonicalError extends Error { at: string }
export function canonical(value: unknown): string;
export function sha256(text: string): string;
export function objectKey(value: unknown): string;
export function encodeObject(value: unknown): { text: string; key: string; bytes: number };
export function utf8Length(text: string): number;
export function pow2ceil(n: number): number;
export function shardCount(count: number, per: number): number;
export function filesShardCount(files: number): number;
export function refsShardCount(entries: number): number;
export function shardOf(pathOrName: string, n: number): number;
export function chunkRows<T, O>(rows: T[], make: (rows: T[], part: number) => O, opts?: { maxRows?: number; maxBytes?: number }): O[];

// ---- clean.mjs ---------------------------------------------------------------------------------
export type CleanResult = { ok: true; value: CodeMapObject } | { ok: false; error: string };
export function cleanObject(data: unknown): CleanResult;
export function cleanRecord(raw: unknown, opts?: { local?: boolean }): FileRecord | null;
export function trimRecord(record: FileRecord, shortOf: (d: DefTuple) => string): { record: FileRecord; trimmed: number };
export function int(v: unknown, min: number, max: number): number;
export function cut(s: string, max: number): string;
export function cleanProse(v: unknown, max: number): string;
export function cleanSig(v: unknown): string;
export function cleanShort(v: unknown): string;
export function validExt(s: unknown): boolean;

// ---- tools.mjs ---------------------------------------------------------------------------------
export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown>; meta: Record<string, unknown> | null }
export const TOOLS: readonly ToolDef[];
export const TOOL_NAMES: readonly string[];
export const KIND_ENUM: readonly string[];
export const PROJECT_DESCRIPTION: string;
export function toolListEntry(tool: ToolDef): { name: string; description: string; inputSchema: Record<string, unknown>; annotations: { readOnlyHint: true }; _meta?: Record<string, unknown> };
export function checkArgs(name: string, raw: unknown): { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

// ---- names.mjs / secrets.mjs -------------------------------------------------------------------
export interface Candidate { kind: "path" | "name"; text: string; path: string | null; line: number | null; ticked: boolean }
export const CODE_NAME_RE: RegExp;
export const FW_NAME_RE: RegExp;
export const STYLE_NAME_RE: RegExp;
export const TOKEN_SHAPES: RegExp[];
export const STOPWORDS: Set<string>;
export function promptCandidates(prompt: string): Candidate[];
export function parseCandidate(q: string): Candidate | null;
export function parseNamePath(raw: string): { type: "name"; name: string; parents: string[]; topLevel: boolean } | { type: "line"; path: string; line: number };
export function isSpecificWord(word: string, ticked?: boolean): boolean;
export function nameSegments(name: string): string[];
export function toShort(sig: string, name: string, lang?: string): string;
export function validDefName(name: unknown, kind: string, framework: boolean): boolean;
export function validRefName(name: unknown): boolean;
export function validStyleName(name: unknown): boolean;
export function validPath(p: unknown): boolean;
export function validBranch(b: unknown): boolean;
export function printableText(s: unknown): string;
export function entropy(s: string): number;
export function hasHighEntropyRun(s: string): boolean;
export function looksTokenShaped(s: string): boolean;
export function looksSecret(s: string): boolean;
export function isNeverRead(pathOrName: string): boolean;
export function scrubProse(s: string): string;
export function scrubLiterals(sig: string, kind: string, lang?: string): string;

// ---- rank.mjs ----------------------------------------------------------------------------------
export interface Edge { from: number; to: number; w: number; targets: number[]; how: string }
export interface RefIn { name: string; count: number; member: boolean; how?: "string" | "scip"; targets?: number[] }
export function isSpecificName(name: string): boolean;
export function specPrior(name: string, definerFiles: number, how: string, opts?: { specific?: number }): number;
export function linkFile(from: number, refs: RefIn[], ctx: {
  definitionsOf: (name: string) => Array<{ row: number; file: number; kind: string }>;
  imports: Set<number>;
  importedNames?: Map<string, Set<number>>;
  folderOf: (file: number) => string;
  secondClass?: boolean;
}, opts?: { specific?: number }): { edges: Edge[]; resolved: Array<{ name: string; member: boolean; how: string; targets: number[] }> };
export function toMilli(w: number): number;
export function capEdges<T extends { from: number; to: number; w: number }>(edges: T[], max?: number): { edges: T[]; dropped: number };
export function pagerank(n: number, edges: Array<{ from: number; to: number; w: number }>, p: Float64Array): Float64Array;
export function teleport(n: number, weights: Map<number, number> | null, rankable?: (i: number) => boolean): Float64Array;
export function globalRank(files: Array<{ flags: number }>, edges: Array<{ from: number; to: number; w: number }>): Float64Array;
export function toRankMicro(r: number): number;
export function seedWeights(seeds: { paths?: number[]; names?: string[]; dirty?: number[]; touched?: number[]; recent?: Array<[number, number]>; partFiles?: number[]; focusText?: Array<[number, number]> }, definerFiles: (name: string) => number[]): Map<number, number>;
export function defScores(g: Snapshot, r: Float64Array, seedFiles?: Set<number>): Float64Array;
export function orderByScore(rows: number[], score: Float64Array, pathOf: (row: number) => string, lineOf: (row: number) => number): number[];

// ---- lexical.mjs -------------------------------------------------------------------------------
export interface Lexicon { docs: Array<{ row: number; tf: Map<string, number>; len: number; sig: string | null }>; df: Map<string, number>; avg: number; n: number }
export function tokenize(text: string): string[];
export function isTestPath(path: string): boolean;
export function isGeneratedPath(path: string): boolean;
export function pathPenalty(path: string, fileFlags?: number): number;
export function buildLexicon(snap: Snapshot): Lexicon;
export function searchDefs(snap: Snapshot, lex: Lexicon, query: string, opts?: { kind?: string; path?: string; max?: number; inScope?: (file: number) => boolean }): Array<{ row: number; score: number; sig: string | null }>;
export function topFiles(snap: Snapshot, lex: Lexicon, text: string, n?: number): Array<[number, number]>;

// ---- snapshot.mjs ------------------------------------------------------------------------------
export interface SnapFile { idx: number; path: string; lang: string; part: string | null; lines: number; nDefs: number; rank: number; blob: string; docIdx: number; flags: number }
export interface SnapDef { row: number; file: number; name: string; kind: string; line: number; end: number; short: string; parent: number; flags: number; docLine: number; stale?: boolean }
export class SnapshotError extends Error {}
export class Snapshot {
  manifest: ManifestObject;
  files: SnapFile[];
  defs: Array<SnapDef | null>;
  edges: Edge[];
  byPath: Map<string, number>;
  byName: Map<string, number[]>;
  byLower: Map<string, number[]>;
  defsByFile: number[][];
  out: Float64Array;
  outBy: number[][];
  inBy: number[][];
  parts: string[];
  docPaths: string[];
  recent: Array<[number, number]>;
  pathOf(file: number): string;
  globalRanks(): Float64Array;
  resolvePath(raw: string): number;
  defAt(file: number, line: number): SnapDef | null;
  qualified(d: SnapDef): string;
  usersOf(row: number): number[];
  definerFiles(name: string): number[];
  record(path: string): FileRecord | null;
  allRecords(): Map<string, FileRecord>;
  refsOf(name: string): [number, Array<[string, number, string | null, string, string | null]>] | null;
  headings(docIdx: number): Array<[number, number, string]>;
}
export function loadSnapshot(src: { manifest: string | ManifestObject; get: (key: string) => CodeMapObject | null }): Snapshot;
export interface Overlay { rec: FileRecord; mtimeMs: number; size: number; b: string; current: { mtimeMs: number; size: number } | null }
export function withOverlay(snap: Snapshot, overlays: Overlay[]): Snapshot;
export function assembleSnapshot(input: {
  scope: string; commit: string | null; branch: string; builtAt: string; agent: string;
  records: FileRecord[]; dirtyPaths?: string[];
  docs?: Array<{ p: string; headings: Array<[number, number, string]> }>;
  recent?: Array<[string, number]>; coreFiles?: Set<string>;
  stats?: { skipped?: number; dropped?: number; trimmed?: number };
}): { manifestKey: string; manifest: ManifestObject; objects: Map<string, CodeMapObject> };
export function isSecondClass(lang: string): boolean;
export function folderOf(path: string): string;
export function baseName(path: string): string;

// ---- render.mjs / query.mjs --------------------------------------------------------------------
/** What the caller knows and the engine may not ask: who is asking, from where, and when. */
export interface QueryContext { project: string; source: "local" | "uploaded"; device?: string | null; now?: number; note?: string | null; dirty?: number; part?: string | null }
export const READ_RULE: string;
export function formatAge(ms: number): string;
export function sha8(commit: string | null): string;
export function staleNote(ageMs: number): string;
export function checkoutNote(mapCommit: string | null, headCommit: string | null): string;
export function noMapText(project: string, app?: string | null): string;
export function headerText(h: Header, now?: number): string;
export function capText(lines: string[], cap?: number): string;
export function makeHeader(snap: Snapshot, ctx?: QueryContext, part?: string | null): Header;
export function matchDefs(snap: Snapshot, raw: string, opts?: { kind?: string; path?: string }): { stage: "exact" | "ci" | "prefix" | "substring"; rows: number[]; otherKinds: number[] | null };
export function symbolHit(snap: Snapshot, d: SnapDef): SymbolHit;
export function answerMap(snap: Snapshot, args: { focus?: string[]; budget?: number; for?: "tool" | "session"; app?: string }, ctx?: QueryContext): { json: MapAnswer; text: string };
export function answerSymbol(snap: Snapshot, args: Record<string, unknown>, ctx?: QueryContext): { json: SymbolAnswer; text: string };
export function answerRefs(snap: Snapshot, args: Record<string, unknown>, ctx?: QueryContext): { json: RefsAnswer | null; text: string };
export function answerOutline(snap: Snapshot, args: Record<string, unknown>, ctx?: QueryContext): { json: Outline | null; text: string };
export function answerRelated(snap: Snapshot, args: Record<string, unknown>, ctx?: QueryContext): { json: Related | null; text: string };
export function answerSearch(snap: Snapshot, args: Record<string, unknown>, ctx?: QueryContext): { json: SymbolAnswer; text: string };
export function answerFiles(snap: Snapshot, args: { prefix?: string; max?: number }, ctx?: QueryContext): { json: { header: Header; files: string[] }; text: string };
export function answerSession(snap: Snapshot, opts?: { chars?: number; dirty?: string[]; touched?: string[]; recent?: boolean; names?: string[]; part?: string | null }, ctx?: QueryContext): { json: MapAnswer; text: string };
export function answerSubagent(snap: Snapshot, opts?: { chars?: number; touched?: string[]; hits?: string[] }, ctx?: QueryContext): { json: MapAnswer; text: string };
export function answerPrompt(snap: Snapshot, opts?: { prompt?: string; candidates?: Candidate[]; shown?: (path: string, line: number) => boolean; dirty?: string[]; touched?: string[] }, ctx?: QueryContext): { text: string; rows: Array<{ type: "EDIT" | "READ" | "MISSING"; path: string | null; line: number }>; hits: string[] };
export function answerFocus(snap: Snapshot, q: string | string[], ctx?: QueryContext): { text: string; rows: Array<{ type: string; path: string | null; line: number }>; hits: string[] };
export function answerImpact(snap: Snapshot, def: { name: string; path: string; line: number }): string;
export function skipPrompt(prompt: string): boolean;
export function sessionChars(v: unknown): number;
export function textMatchLines(rows: Array<{ path: string; line: number; kind?: string; name?: string; start?: number; end?: number; text?: string; shownBefore?: boolean }>, opts?: { scanned?: number | null; of?: number | null }): string[];
export function testsReaching(snap: Snapshot, file: number): string[];
export function siblingsOf(snap: Snapshot, path: string): string[];
export function lexiconOf(snap: Snapshot): Lexicon;
export function rankWith(snap: Snapshot, seeds?: Parameters<typeof seedWeights>[0], seedFiles?: Set<number>): { r: Float64Array; scores: Float64Array; seeded: boolean };
export function runTool(name: string, snap: Snapshot, args: unknown, ctx?: QueryContext): { ok: true; text: string; json: unknown } | { ok: false; error: string };
export function runView(view: string, snap: Snapshot, params?: Record<string, unknown>, ctx?: QueryContext): { ok: true; text: string; json: unknown } | { ok: false; error: string };
