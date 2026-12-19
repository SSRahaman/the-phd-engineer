/**
 * Field-by-field rebuild of a code-map object (§10.4). The server runs it on every uploaded object
 * and re-hashes the result; the agent runs it before hashing, so an honest object comes out
 * unchanged (a fixed point) and only a bad or tampered one changes, gets a new hash and is refused
 * as "changed by validation (hash mismatch)".
 *
 * Contract (frozen, §19.3 item 4): `cleanObject(data) → { ok: true, value } | { ok: false, error }`.
 * `ok: false` is for what cannot be rebuilt at all (no kind, a float, too large, a manifest without
 * a scope). Everything else is rebuilt from known fields only: unknown fields are dropped, every
 * string is capped, a row with a bad name or path is dropped, a secret-looking text becomes "…".
 *
 * >>> WHY the engine's own `int()` and not `projectIndex.ts`'s `nat()`: `nat` maps -1 to 0, and -1
 * means "none" in `parentRow` and `docIdx`; copying it would corrupt every such row (verifier
 * note 21).
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { BLOB_RE, CODE_KINDS, COMMIT_RE, EDGE_HOW, FLAG, HOW, ISO_RE, KEY_RE, LANG_RE, LIMITS, PART_RE, SCOPE_RE, STYLE_KINDS, TIERS } from "./contract.mjs";
import { canonical, shardOf, utf8Length } from "./canonical.mjs";
import { validBranch, validDefName, validPath, validRefName, validStyleName, looksTokenShaped } from "./names.mjs";
import { looksSecret } from "./secrets.mjs";

// ---- helpers ------------------------------------------------------------------------------------

/** A whole number in [min, max]; anything else becomes `min` (so -1 survives where min is -1). */
export function int(v, min, max) {
  if (!Number.isSafeInteger(v)) return min;
  return v < min ? min : v > max ? max : v;
}
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

/** `s` cut to `max` UTF-16 units with "…", never splitting a surrogate pair. */
export function cut(s, max) {
  if (s.length <= max) return s;
  let end = max - 1;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end) + "…";
}
const text = (v, max) => (typeof v === "string" ? cut(v, max) : "");

/** A doc line or heading: capped, and the whole of it "…" when it looks secret (§10.4). */
export const cleanProse = (v, max) => {
  const s = text(v, max);
  return looksSecret(s) ? "…" : s;
};

const LITERAL = /"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
/**
 * A signature: capped at 180 (setting the trimmed bit is the caller's job), and "…" when it holds a
 * credential shape, or a quoted literal whose contents look secret. The extractor has already cut
 * bodies and replaced literals (§2.3); this is the backstop.
 */
export function cleanSig(v) {
  const s = text(v, LIMITS.MAX_SIG);
  if (looksTokenShaped(s)) return "…";
  for (const m of s.matchAll(LITERAL)) if (looksSecret(m[1] ?? m[2] ?? "")) return "…";
  return s;
}

const SHORT_DROP = /[^\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~[\](),… ]/gu;
/** `short` (§15.3): the name charset plus `(),… `, ≤ 60 chars, "…" for a credential shape. */
export function cleanShort(v) {
  const s = cut(text(v, 400).replace(SHORT_DROP, "").replace(/\s+/g, " ").trim(), LIMITS.MAX_SHORT);
  return looksTokenShaped(s) ? "…" : s;
}

/** An `ext` entry: a package name only (`name`, `@scope/name`), never a path, URL or specifier. */
export const validExt = (s) => typeof s === "string" && s.length <= 214 && /^(?:@[A-Za-z0-9._+-]+\/)?[A-Za-z0-9_+-][A-Za-z0-9._+-]*$/.test(s) && !looksTokenShaped(s);

const sortedUnique = (a) => [...new Set(a)].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

function hasFloat(v, depth = 0) {
  if (depth > 32) return "nested too deeply";
  if (typeof v === "number") return Number.isSafeInteger(v) ? null : "floats are refused; weights are stored ×1000 and ranks ×1e9";
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) {
      const bad = hasFloat(x, depth + 1);
      if (bad) return bad;
    }
  }
  return null;
}

// ---- FileRecord (§2.1) ----------------------------------------------------------------------------

/**
 * One FileRecord rebuilt, or null when it has no valid path, language or blob. `local: true` keeps
 * the references map `r`, which never leaves the machine; without it `r` is dropped.
 */
export function cleanRecord(raw, { local = false } = {}) {
  const r = obj(raw);
  if (!validPath(r.p) || typeof r.l !== "string" || !LANG_RE.test(r.l) || typeof r.b !== "string" || !BLOB_RE.test(r.b)) return null;
  const doc = r.doc && typeof r.doc === "object" && validPath(r.doc.p)
    ? { p: r.doc.p, ln: int(r.doc.ln, 1, 10_000_000), h: typeof r.doc.h === "string" ? cleanProse(r.doc.h, LIMITS.MAX_HEADING) : null }
    : null;
  const out = {
    p: r.p,
    l: r.l,
    t: TIERS.includes(r.t) ? r.t : "rx",
    n: int(r.n, 0, 10_000_000),
    b: r.b,
    pt: typeof r.pt === "string" && PART_RE.test(r.pt) ? r.pt : null,
    err: int(r.err, 0, 100),
    doc,
    imp: sortedUnique(list(r.imp, 10_000).filter(validPath)).slice(0, LIMITS.MAX_IMPORTS),
    ext: sortedUnique(list(r.ext, 10_000).filter(validExt)).slice(0, LIMITS.MAX_EXT),
    d: cleanDefTuples(list(r.d, LIMITS.MAX_DEFS_PER_FILE)),
    s: list(r.s, LIMITS.MAX_STYLES_PER_FILE).filter((x) => Array.isArray(x) && validStyleName(x[0]) && STYLE_KINDS.includes(x[1]))
      .map((x) => [x[0], x[1], int(x[2], 1, 10_000_000)]),
  };
  if (local) out.r = cleanRefsMap(r.r);
  return out;
}

/** Definition tuples; a dropped row's children lose their parent, later parents are renumbered. */
function cleanDefTuples(rows) {
  const keep = [];
  const newIndex = new Map();
  rows.forEach((x, i) => {
    if (!Array.isArray(x) || !CODE_KINDS.includes(x[1])) return;
    const flags = int(x[7], 0, 15);
    if (!validDefName(x[0], x[1], !!(flags & FLAG.FRAMEWORK))) return;
    newIndex.set(i, keep.length);
    keep.push({ x, i, flags });
  });
  return keep.map(({ x, i, flags }) => {
    const line = int(x[2], 1, 10_000_000);
    const rawSig = typeof x[4] === "string" ? x[4] : "";
    const sig = cleanSig(rawSig);
    const parentOld = int(x[6], -1, rows.length - 1);
    const parent = parentOld === i || parentOld < 0 || !newIndex.has(parentOld) ? -1 : newIndex.get(parentOld);
    return [
      x[0], x[1], line, int(x[3], line, 10_000_000), sig,
      typeof x[5] === "string" ? cleanProse(x[5], LIMITS.MAX_DOC) : null,
      parent,
      rawSig.length > LIMITS.MAX_SIG ? flags | FLAG.TRIMMED : flags,
      int(x[8], 0, 10_000_000),
    ];
  });
}

// >>> RULE: maps keyed by a name or a path are built with Object.fromEntries, never `out[k] = v`:
// `__proto__` is a valid name and a valid file name, and an assignment would set the prototype.
function cleanRefsMap(v) {
  const out = [];
  for (const [name, entry] of Object.entries(obj(v))) {
    if (out.length >= LIMITS.MAX_REF_NAMES_PER_FILE) break;
    if (!validRefName(name) || !Array.isArray(entry)) continue;
    const lines = sortedUnique(list(entry[1], LIMITS.MAX_REF_LINES_PER_NAME).filter((l) => Number.isSafeInteger(l) && l >= 1)).sort((a, b) => a - b);
    const row = [int(entry[0], 1, 1_000_000_000), lines, entry[2] === 1 ? 1 : 0];
    // >>> RULE: a framework string (§4.2: a Frappe dotted path, a DocType name, an IPC channel) is
    // pinned: `"string"`, and optionally the files its definition must be in. Local only, like `r`.
    if (entry[3] === "string") {
      row.push("string");
      const to = sortedUnique(list(entry[4], LIMITS.MAX_EDGE_TARGETS).filter(validPath));
      if (to.length) row.push(to);
    }
    out.push([name, row]);
  }
  return Object.fromEntries(out);
}

/**
 * §10.2 shard overflow: a record whose canonical form exceeds 256 KB loses, step by step, every
 * definition's doc line, then every signature (cut to its `short`), then everything but its path.
 * `shortOf(def)` gives the short form. Returns `{ record, trimmed }` (steps taken, for `stats`).
 */
export function trimRecord(record, shortOf) {
  const size = (r) => utf8Length(canonical(r));
  let rec = record;
  let trimmed = 0;
  if (size(rec) <= LIMITS.MAX_RECORD_BYTES) return { record: rec, trimmed };
  rec = { ...rec, d: rec.d.map((d) => [d[0], d[1], d[2], d[3], d[4], null, d[6], d[7], d[8]]) };
  trimmed++;
  if (size(rec) <= LIMITS.MAX_RECORD_BYTES) return { record: rec, trimmed };
  rec = { ...rec, d: rec.d.map((d) => [d[0], d[1], d[2], d[3], shortOf(d), null, d[6], d[7] | FLAG.TRIMMED, d[8]]) };
  trimmed++;
  if (size(rec) <= LIMITS.MAX_RECORD_BYTES) return { record: rec, trimmed };
  return { record: { ...rec, d: [], s: [], imp: [], ext: [], doc: null }, trimmed: trimmed + 1 };
}

// ---- objects (§10.2) ------------------------------------------------------------------------------

const keys = (v, max) => {
  const a = list(v, max + 1);
  return a.length <= max && a.every((k) => typeof k === "string" && KEY_RE.test(k)) ? a : null;
};
const nats = (v, names) => Object.fromEntries(names.map((k) => [k, int(obj(v)[k], 0, 1_000_000_000)]));

function manifest(m) {
  if (typeof m.scope !== "string" || !SCOPE_RE.test(m.scope)) return "manifest.scope must be repo or app.<name>";
  if (m.commit !== null && !(typeof m.commit === "string" && COMMIT_RE.test(m.commit))) return "manifest.commit must be 40 hex or null";
  if (!validBranch(m.branch)) return "manifest.branch is not a branch name";
  if (typeof m.builtAt !== "string" || !ISO_RE.test(m.builtAt)) return "manifest.builtAt must be an ISO-8601 UTC time";
  if (!Number.isSafeInteger(m.engine) || m.engine < 1) return "manifest.engine must be the engine version";
  const graph = typeof m.graph === "string" && KEY_RE.test(m.graph) ? m.graph : null;
  const docs = keys(m.docs, LIMITS.MAX_MANIFEST_KEYS);
  const defs = keys(m.defs, LIMITS.MAX_MANIFEST_KEYS);
  const edges = keys(m.edges, LIMITS.MAX_MANIFEST_KEYS);
  const shards = (v) => {
    const o = obj(v);
    const k = keys(o.keys, LIMITS.MAX_SHARDS);
    return k && k.length >= 1 && o.n === k.length ? { n: k.length, keys: k } : null;
  };
  const files = shards(m.files);
  const refs = shards(m.refs);
  if (!graph || !docs || !defs || !edges || !files || !refs) return "manifest keys must be 64 hex, and files / refs must list n shard keys";
  const total = 1 + docs.length + defs.length + edges.length + files.keys.length + refs.keys.length;
  if (total > LIMITS.MAX_MANIFEST_KEYS) return `manifest lists ${total} keys; at most ${LIMITS.MAX_MANIFEST_KEYS}`;
  const langs = Object.entries(obj(m.langs)).filter(([k]) => LANG_RE.test(k)).slice(0, LIMITS.MAX_LANGS);
  return {
    kind: "manifest", v: 1,
    scope: m.scope, commit: m.commit, branch: m.branch,
    dirty: int(m.dirty, 0, 1_000_000_000),
    dirtyPaths: sortedUnique(list(m.dirtyPaths, 10_000).filter(validPath)).slice(0, LIMITS.MAX_DIRTY_PATHS),
    builtAt: m.builtAt,
    agent: typeof m.agent === "string" && /^[\x20-\x7e]{1,60}$/.test(m.agent) ? m.agent : "",
    tiers: nats(m.tiers, ["ts", "rx", "json", "scip"]),
    langs: Object.fromEntries(langs.map(([k, n]) => [k, int(n, 0, 1_000_000_000)])),
    counts: nats(m.counts, ["files", "defs", "refs", "edges", "docs", "styles"]),
    stats: nats(m.stats, ["skipped", "dropped", "trimmed"]),
    engine: m.engine,
    graph, docs, defs, edges, files, refs,
  };
}

function graph(g) {
  const docPaths = list(g.docPaths, LIMITS.MAX_DOCS).filter(validPath);
  const files = list(g.files, LIMITS.MAX_FILES)
    .filter((f) => Array.isArray(f) && validPath(f[0]) && typeof f[1] === "string" && LANG_RE.test(f[1]) && typeof f[6] === "string" && BLOB_RE.test(f[6]))
    .map((f) => [f[0], f[1], typeof f[2] === "string" && PART_RE.test(f[2]) ? f[2] : null, int(f[3], 0, 10_000_000), int(f[4], 0, LIMITS.MAX_DEFS_PER_FILE), int(f[5], 0, 1_000_000_000), f[6], int(f[7], -1, docPaths.length - 1), int(f[8], 0, 7)]);
  return {
    kind: "graph", v: 1,
    files,
    parts: sortedUnique(list(g.parts, 1000).filter((p) => typeof p === "string" && PART_RE.test(p))),
    docPaths,
    recent: list(g.recent, 5000).filter((x) => Array.isArray(x)).map((x) => [int(x[0], 0, Math.max(0, files.length - 1)), int(x[1], 0, 4)]),
  };
}

function docs(o) {
  return {
    kind: "docs", v: 1, part: int(o.part, 0, 1_000_000),
    docs: list(o.docs, LIMITS.MAX_DOCS).filter((x) => Array.isArray(x)).map((x) => [
      int(x[0], 0, LIMITS.MAX_DOCS - 1),
      list(x[1], LIMITS.MAX_HEADINGS_PER_DOC).filter((h) => Array.isArray(h)).map((h) => [int(h[0], 1, 10_000_000), int(h[1], 1, 6), cleanProse(h[2], LIMITS.MAX_HEADING)]),
    ]),
  };
}

function defs(o) {
  return {
    kind: "defs", v: 1, part: int(o.part, 0, 1_000_000),
    rows: list(o.rows, LIMITS.MAX_CHUNK_ROWS)
      .filter((x) => Array.isArray(x) && CODE_KINDS.includes(x[2]) && validDefName(x[1], x[2], !!(int(x[7], 0, 15) & FLAG.FRAMEWORK)))
      .map((x) => {
        const line = int(x[3], 1, 10_000_000);
        return [int(x[0], 0, LIMITS.MAX_FILES - 1), x[1], x[2], line, int(x[4], line, 10_000_000), cleanShort(x[5]), int(x[6], -1, LIMITS.MAX_DEFS - 1), int(x[7], 0, 15), int(x[8], 0, 10_000_000)];
      }),
  };
}

function edges(o) {
  return {
    kind: "edges", v: 1, part: int(o.part, 0, 1_000_000),
    rows: list(o.rows, LIMITS.MAX_CHUNK_ROWS)
      .filter((x) => Array.isArray(x) && EDGE_HOW.includes(x[4]) && x[0] !== x[1])
      .map((x) => [
        int(x[0], 0, LIMITS.MAX_FILES - 1), int(x[1], 0, LIMITS.MAX_FILES - 1), int(x[2], 1, 1_000_000_000_000),
        sortedUnique(list(x[3], LIMITS.MAX_EDGE_TARGETS).filter((t) => Number.isSafeInteger(t) && t >= 0 && t < LIMITS.MAX_DEFS)).sort((a, b) => a - b),
        x[4],
      ]),
  };
}

function shardHead(o) {
  const of = int(o.of, 1, LIMITS.MAX_SHARDS);
  if (of !== o.of || (of & (of - 1)) !== 0) return null;
  const shard = int(o.shard, 0, of - 1);
  return shard === o.shard ? { shard, of } : null;
}

function files(o) {
  const head = shardHead(o);
  if (!head) return "files.shard / files.of must be a shard of a power-of-two count";
  const records = [];
  for (const [path, rec] of Object.entries(obj(o.records)).slice(0, LIMITS.MAX_FILES)) {
    if (shardOf(path, head.of) !== head.shard) continue;
    const r = cleanRecord(rec);
    if (r && r.p === path) records.push([path, r]);
  }
  return { kind: "files", v: 1, ...head, records: Object.fromEntries(records) };
}

function refs(o) {
  const head = shardHead(o);
  if (!head) return "refs.shard / refs.of must be a shard of a power-of-two count";
  const names = [];
  for (const [name, entry] of Object.entries(obj(o.names))) {
    if (!validRefName(name) || !Array.isArray(entry) || shardOf(name, head.of) !== head.shard) continue;
    const rows = list(entry[1], LIMITS.MAX_REFS_PER_NAME)
      .filter((x) => Array.isArray(x) && validPath(x[0]) && HOW.includes(x[3]) && (x[2] === null || validRefName(x[2])) && (x[4] === null || validPath(x[4])))
      .map((x) => [x[0], int(x[1], 1, 10_000_000), x[2], x[3], x[4]]);
    names.push([name, [int(entry[0], rows.length, 1_000_000_000), rows]]);
  }
  return { kind: "refs", v: 1, ...head, names: Object.fromEntries(names) };
}

const BUILDERS = { manifest, graph, docs, defs, edges, files, refs };

/** @returns {{ ok: true, value: object } | { ok: false, error: string }} */
export function cleanObject(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "not an object" };
  const build = Object.hasOwn(BUILDERS, data.kind) ? BUILDERS[data.kind] : null;
  if (!build) return { ok: false, error: "unknown kind" };
  if (data.v !== 1) return { ok: false, error: "v must be 1" };
  const bad = hasFloat(data);
  if (bad) return { ok: false, error: bad };
  const value = build(data);
  if (typeof value === "string") return { ok: false, error: value };
  const bytes = utf8Length(canonical(value));
  if (bytes > LIMITS.MAX_OBJECT_BYTES) return { ok: false, error: `object is ${bytes} bytes; at most ${LIMITS.MAX_OBJECT_BYTES}` };
  return { ok: true, value };
}
