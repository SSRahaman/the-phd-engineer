/**
 * A snapshot in memory: the objects one manifest lists (§10.2), indexed for the queries.
 *
 * `loadSnapshot({ manifest, get })` reads the manifest, `graph`, every `defs` and `edges` chunk at
 * once (the ranking needs all of them), and `docs`, `files` and `refs` objects only when a query
 * asks. `get(key)` returns the parsed object or null; the caller decides where objects come from
 * (the local cache, the bucket through the server's LRU, a fixture). Nothing here touches a disk.
 *
 * >>> RULE: bad rows are skipped at load (§15.4): a definition whose file index is out of range, an
 * edge whose ends are, a target that names no definition. A row index keeps its slot (null) so
 * every other index still means what the builder meant.
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { CODE_KINDS, DR, ENGINE_VERSION, ER, FILE_FLAG, FLAG, GF, KEY_RE, LIMITS, isMemberKind } from "./contract.mjs";
import { canonical, chunkRows, encodeObject, filesShardCount, refsShardCount, shardOf, utf8Length } from "./canonical.mjs";
import { cleanRecord, trimRecord } from "./clean.mjs";
import { isGeneratedPath, isTestPath } from "./lexical.mjs";
import { nameSegments, toShort, validPath } from "./names.mjs";
import { capEdges, cmp, globalRank, linkFile, toMilli, toRankMicro } from "./rank.mjs";

export class SnapshotError extends Error {
  constructor(message) { super(message); this.name = "SnapshotError"; }
}

const need = (get, key, kind) => {
  const o = typeof key === "string" && KEY_RE.test(key) ? get(key) : null;
  if (!o || o.kind !== kind) throw new SnapshotError(`the ${kind} object ${String(key).slice(0, 12)} is missing`);
  return o;
};

/** The folder part of a path ("" at the root). */
export const folderOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);

/**
 * @param {{ manifest: string | object, get: (key: string) => object | null }} src
 *   `manifest` is the manifest's key or the manifest object itself
 */
export function loadSnapshot({ manifest, get }) {
  const m = typeof manifest === "string" ? need(get, manifest, "manifest") : manifest;
  if (!m || m.kind !== "manifest") throw new SnapshotError("not a manifest");
  const graph = need(get, m.graph, "graph");
  const defRows = [];
  for (const k of m.defs) defRows.push(...need(get, k, "defs").rows);
  const edgeRows = [];
  for (const k of m.edges) edgeRows.push(...need(get, k, "edges").rows);
  return new Snapshot(m, graph, defRows, edgeRows, get);
}

export class Snapshot {
  constructor(manifest, graph, defRows, edgeRows, get) {
    this.manifest = manifest;
    this.get = get;
    this.parts = graph.parts || [];
    this.docPaths = graph.docPaths || [];
    this.files = graph.files.map((f, idx) => ({
      idx, path: f[GF.PATH], lang: f[GF.LANG], part: f[GF.PART], lines: f[GF.LINES], nDefs: f[GF.DEFS],
      rank: f[GF.RANK], blob: f[GF.BLOB], docIdx: f[GF.DOC], flags: f[GF.FLAGS],
    }));
    this.byPath = new Map(this.files.map((f) => [f.path, f.idx]));
    const n = this.files.length;
    this.recent = (graph.recent || []).filter(([i, k]) => i >= 0 && i < n && k >= 0 && k <= 4);
    this.defs = defRows.map((d, row) => (d[DR.FILE] >= 0 && d[DR.FILE] < n && CODE_KINDS.includes(d[DR.KIND])
      ? { row, file: d[DR.FILE], name: d[DR.NAME], kind: d[DR.KIND], line: d[DR.LINE], end: d[DR.END], short: d[DR.SHORT], parent: d[DR.PARENT], flags: d[DR.FLAGS], docLine: d[DR.DOC_LINE] }
      : null));
    for (const d of this.defs) if (d && (d.parent >= this.defs.length || d.parent === d.row || (d.parent >= 0 && !this.defs[d.parent]))) d.parent = -1;
    this.edges = edgeRows
      .filter((e) => e[ER.FROM] >= 0 && e[ER.FROM] < n && e[ER.TO] >= 0 && e[ER.TO] < n && e[ER.FROM] !== e[ER.TO] && e[ER.W] > 0)
      .map((e) => ({ from: e[ER.FROM], to: e[ER.TO], w: e[ER.W], targets: e[ER.TARGETS].filter((t) => this.defs[t]), how: e[ER.HOW] }))
      .sort((a, b) => a.from - b.from || a.to - b.to);
    this.index();
    this.cache = new Map();
    this.overlaid = new Map();
  }

  /** (Re)build every derived index from `files`, `defs` and `edges`. */
  index() {
    const n = this.files.length;
    this.defsByFile = Array.from({ length: n }, () => []);
    this.byName = new Map();
    this.byLower = new Map();
    for (const d of this.defs) {
      if (!d || d.stale) continue;
      this.defsByFile[d.file].push(d.row);
      push(this.byName, d.name, d.row);
      push(this.byLower, d.name.toLowerCase(), d.row);
    }
    for (const rows of this.defsByFile) rows.sort((a, b) => this.defs[a].line - this.defs[b].line || a - b);
    this.out = new Float64Array(n);
    this.outBy = Array.from({ length: n }, () => []);
    this.inBy = Array.from({ length: n }, () => []);
    this.edges.forEach((e, i) => {
      this.out[e.from] += e.w;
      this.outBy[e.from].push(i);
      this.inBy[e.to].push(i);
    });
  }

  get header() { return this.manifest; }
  pathOf(fileIdx) { return this.files[fileIdx]?.path; }
  /** The stored global rank of a file, as a float. */
  globalRankOf(fileIdx) { return (this.files[fileIdx]?.rank || 0) / 1e9; }
  globalRanks() { return Float64Array.from(this.files, (f) => f.rank / 1e9); }

  /** Files in global-rank order (rank descending, then path). */
  byRank(fileIdxs) {
    return [...fileIdxs].sort((a, b) => this.files[b].rank - this.files[a].rank || cmp(this.files[a].path, this.files[b].path));
  }

  /**
   * A path as a person or a prompt names it: exact; else a unique file ending in `/<p>`; else a
   * unique file with that base name (§12.3). → file index or -1.
   */
  resolvePath(raw) {
    const p = String(raw ?? "").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!p) return -1;
    if (this.byPath.has(p)) return this.byPath.get(p);
    const suffix = this.files.filter((f) => f.path.endsWith("/" + p));
    if (suffix.length === 1) return suffix[0].idx;
    if (suffix.length > 1 || p.includes("/")) return -1;
    const base = this.files.filter((f) => baseName(f.path) === p);
    return base.length === 1 ? base[0].idx : -1;
  }

  /** The innermost definition of a file whose range holds `line`, or null. */
  defAt(fileIdx, line) {
    let best = null;
    for (const row of this.defsByFile[fileIdx] || []) {
      const d = this.defs[row];
      if (d.line <= line && line <= d.end && (!best || d.end - d.line <= best.end - best.line)) best = d;
    }
    return best;
  }

  /** `Parent.name` for a member, the name otherwise (§7.2). */
  qualified(d) {
    const p = d.parent >= 0 ? this.defs[d.parent] : null;
    return p && (isMemberKind(d.kind) || d.flags & FLAG.MEMBER) ? `${p.name}.${d.name}` : d.name;
  }

  /** The names of a definition's enclosing definitions, innermost first. */
  parentNames(d) {
    const out = [];
    for (let p = d.parent, guard = 0; p >= 0 && this.defs[p] && guard < 64; p = this.defs[p].parent, guard++) out.push(this.defs[p].name);
    return out;
  }

  /** Distinct files that have an edge carrying definition `row` as a target. */
  usersOf(row) {
    const d = this.defs[row];
    if (!d) return [];
    const files = new Set();
    for (const i of this.inBy[d.file]) if (this.edges[i].targets.includes(row)) files.add(this.edges[i].from);
    return [...files];
  }

  /** Every distinct file defining `name`. */
  definerFiles(name) {
    return [...new Set((this.byName.get(name) || []).map((r) => this.defs[r].file))];
  }

  // ---- objects loaded on demand ---------------------------------------------------------------

  object(key) {
    if (!this.cache.has(key)) this.cache.set(key, KEY_RE.test(key) ? this.get(key) : null);
    return this.cache.get(key);
  }

  /** The FileRecord of a path (from its `files` shard; an overlay's when one applies), or null. */
  record(path) {
    if (this.overlaid.has(path)) return this.overlaid.get(path);
    const { n, keys } = this.manifest.files;
    const shard = this.object(keys[shardOf(path, n)]);
    // own properties only: a file may be called `constructor` or `__proto__`
    return shard?.kind === "files" && shard.records && Object.hasOwn(shard.records, path) ? shard.records[path] : null;
  }

  /** Every record, shard by shard (lexical search and the style kind need them all). */
  allRecords() {
    const out = new Map();
    for (const k of this.manifest.files.keys) {
      const shard = this.object(k);
      if (shard?.kind === "files") for (const [p, r] of Object.entries(shard.records || {})) out.set(p, r);
    }
    for (const [p, r] of this.overlaid) out.set(p, r);
    return out;
  }

  /** `[total, entries]` of a referenced name, or null when its shard cannot be read. */
  refsOf(name) {
    const { n, keys } = this.manifest.refs;
    const shard = this.object(keys[shardOf(name, n)]);
    if (shard?.kind !== "refs") return null;
    return shard.names && Object.hasOwn(shard.names, name) ? shard.names[name] : [0, []];
  }

  /** The headings `[line, level, text]` of doc `docIdx`. */
  headings(docIdx) {
    if (!this.headingIndex) {
      this.headingIndex = new Map();
      for (const k of this.manifest.docs) {
        const o = this.object(k);
        if (o?.kind === "docs") for (const [i, h] of o.docs || []) this.headingIndex.set(i, h);
      }
    }
    return this.headingIndex.get(docIdx) || [];
  }

  /** A def's doc reference (§14.4 DocRef): its own doc line when it has one, else the file's doc. */
  docRefOf(d) {
    const f = this.files[d.file];
    const rec = this.record(f.path);
    const docPath = rec?.doc?.p ?? (f.docIdx >= 0 ? this.docPaths[f.docIdx] : null);
    if (!docPath) return null;
    if (d.docLine > 0) {
      const di = this.docPaths.indexOf(docPath);
      const h = di >= 0 ? this.headings(di).find((x) => x[0] === d.docLine) : null;
      return { path: docPath, line: d.docLine, heading: h ? h[2] : null };
    }
    return { path: docPath, line: rec?.doc?.ln ?? 1, heading: rec?.doc ? rec.doc.h : null };
  }
}

function push(map, k, v) {
  const a = map.get(k);
  if (a) a.push(v); else map.set(k, [v]);
}

// ---- overlays (§8.2) --------------------------------------------------------------------------------

/** Languages with the local-binding filter (§2.4); every other one gets the ×0.5 name-edge rule. */
const FIRST_CLASS = new Set(["typescript", "tsx", "javascript", "python", "go", "rust", "java"]);
export const isSecondClass = (lang) => !FIRST_CLASS.has(lang);

/**
 * The snapshot with the hooks' fresher records applied, in memory (§8.2 "Overlay"). Each overlay is
 * `{ rec, mtimeMs, size, b, current }`, where `current` is the file's `lstat` `{ mtimeMs, size }`
 * NOW (null when it is gone): the caller stats, the engine decides. An overlay applies only when
 * `current` equals its stamp and its blob differs from the snapshot's — so an overlay written on
 * another branch is ignored after `git switch`.
 * Applied: the file's definitions are replaced, its outgoing edges are recomputed with the §5.2
 * ladder, and inbound edges keep the snapshot's values (a target is moved to the new definition of
 * the same name and kind when there is one). Returns the same snapshot when nothing applies.
 */
export function withOverlay(snap, overlays) {
  const apply = (overlays || []).filter((o) => {
    const rec = o?.rec;
    if (!rec || typeof rec.p !== "string" || !o.current) return false;
    if (o.current.mtimeMs !== o.mtimeMs || o.current.size !== o.size) return false;
    const i = snap.byPath.get(rec.p);
    return i === undefined || snap.files[i].blob !== o.b;
  });
  if (!apply.length) return snap;
  const s = Object.create(Snapshot.prototype);
  Object.assign(s, snap, {
    files: snap.files.map((f) => ({ ...f })),
    defs: snap.defs.map((d) => (d ? { ...d } : null)),
    byPath: new Map(snap.byPath),
    cache: snap.cache,
    overlaid: new Map(snap.overlaid),
    headingIndex: snap.headingIndex,
  });
  let edges = snap.edges.map((e) => ({ ...e, targets: [...e.targets] }));
  const touched = [];
  for (const { rec, b } of apply) {
    let fi = s.byPath.get(rec.p);
    if (fi === undefined) {
      fi = s.files.length;
      s.files.push({ idx: fi, path: rec.p, lang: rec.l, part: rec.pt ?? null, lines: rec.n, nDefs: 0, rank: 0, blob: b, docIdx: rec.doc ? s.docPaths.indexOf(rec.doc.p) : -1, flags: 0 });
      s.byPath.set(rec.p, fi);
    }
    const f = s.files[fi];
    Object.assign(f, { lines: rec.n, blob: b, nDefs: rec.d.length });
    const old = s.defs.filter((d) => d && d.file === fi && !d.stale);
    for (const d of old) d.stale = true;
    const base = s.defs.length;
    rec.d.forEach((t, i) => {
      s.defs.push({ row: base + i, file: fi, name: t[0], kind: t[1], line: t[2], end: t[3], short: toShort(t[4], t[0], rec.l), parent: t[6] >= 0 ? base + t[6] : -1, flags: t[7], docLine: t[8] });
    });
    const moved = new Map();
    for (const d of old) {
      const now = s.defs.slice(base).find((x) => x.name === d.name && x.kind === d.kind);
      if (now) moved.set(d.row, now.row);
    }
    edges = edges.filter((e) => e.from !== fi);
    for (const e of edges) if (e.to === fi) e.targets = [...new Set(e.targets.map((t) => moved.get(t) ?? t))].sort((a, b) => a - b);
    const { r, ...cloudRec } = rec;
    s.overlaid.set(rec.p, cloudRec);
    touched.push({ fi, rec, refs: r || {} });
  }
  s.edges = edges;
  s.index();
  // outgoing edges after every overlay's definitions are in, so two edited files can link to each other
  for (const { fi, rec, refs } of touched) {
    const imports = new Set((rec.imp || []).map((p) => s.byPath.get(p)).filter((x) => x !== undefined));
    const definitionsOf = (name) => (s.byName.get(name) || []).map((row) => s.defs[row]);
    const { edges: out } = linkFile(fi, refsIn(refs, definitionsOf, (p) => s.byPath.get(p)), {
      definitionsOf,
      imports,
      folderOf: (i) => folderOf(s.files[i].path),
      secondClass: isSecondClass(rec.l),
    });
    s.edges.push(...out.map((e) => ({ ...e, w: toMilli(e.w) })));
  }
  s.edges.sort((a, b) => a.from - b.from || a.to - b.to);
  s.index();
  return s;
}

/**
 * A record's `r` map as ladder input (§5.2). An entry `[count, lines, member, "string", toPaths?]`
 * is a framework string (§4.2): it is pinned to the definitions of that name, only those in
 * `toPaths` when the extractor knew the file (a Frappe dotted path names its module), so it takes
 * the `string` rung (weight 1.0) instead of falling to `unique` or `name`.
 * @param {object} r the record's references map
 * @param {(name: string) => Array<{row: number, file: number}>} definitionsOf
 * @param {(path: string) => number | undefined} fileOf
 */
export function refsIn(r, definitionsOf, fileOf) {
  return Object.entries(r || {}).map(([name, v]) => {
    const ref = { name, count: v[0], member: v[2] === 1 };
    if (v[3] !== "string") return ref;
    const files = Array.isArray(v[4]) ? new Set(v[4].map(fileOf).filter((x) => x !== undefined)) : null;
    ref.how = "string";
    ref.targets = (definitionsOf(name) || []).filter((d) => !files || files.has(d.file)).map((d) => d.row);
    return ref;
  });
}

/** Is the file a style-only or core-app file (never a ranking node)? */
export const notRanked = (f) => !!(f.flags & (FILE_FLAG.STYLE | FILE_FLAG.CORE));

/** Segments of a path for the lexical scorer and siblings. */
export const pathSegments = (p) => p.split("/").flatMap((seg) => nameSegments(seg));

// ---- assembling the objects (§10.2) -------------------------------------------------------------------

const STYLE_LANGS = new Set(["css", "scss", "sass", "less", "html"]);
const keepClass = (p) => (isGeneratedPath(p) ? 2 : isTestPath(p) ? 1 : 0);

/**
 * Records in, the snapshot's objects out (§10.2 build step 6, pure). The builder (CM2,
 * `lib/codemap/build.mjs`) reads files and extracts records; this turns them into the graph, the
 * defs / edges / docs chunks, the files and refs shards and the manifest, applying every cap and
 * trim rule of §10.2, so what the device stores and uploads is exactly what `loadSnapshot` reads.
 *
 * @param {object} input
 * @param {string} input.scope
 * @param {string|null} input.commit
 * @param {string} input.branch
 * @param {string[]} [input.dirtyPaths] every uncommitted path in scope (the count is kept exact)
 * @param {string} input.builtAt
 * @param {string} input.agent
 * @param {object[]} input.records FileRecords with their local `r`
 * @param {Array<{ p: string, headings: Array<[number, number, string]> }>} [input.docs] every `.md` of the scope
 * @param {Array<[string, number]>} [input.recent] [path, i]: changed in the i-th latest commit
 * @param {Set<string>} [input.coreFiles] files of a Frappe core app (definitions only, never ranked)
 * @param {{ skipped?: number, dropped?: number, trimmed?: number }} [input.stats]
 * @returns {{ manifestKey: string, manifest: object, objects: Map<string, object> }}
 */
export function assembleSnapshot(input) {
  const stats = { skipped: input.stats?.skipped || 0, dropped: input.stats?.dropped || 0, trimmed: input.stats?.trimmed || 0 };
  let records = (input.records || []).map((r) => cleanRecord(r, { local: true })).filter(Boolean)
    .sort((a, b) => cmp(a.p, b.p)).filter((r, i, a) => i === 0 || a[i - 1].p !== r.p).slice(0, LIMITS.MAX_FILES);
  records = capDefinitions(records, stats);

  // docs: every .md, headings capped (§10.2 docs; deeper levels go first, then docs in path order)
  const docInput = (input.docs || []).filter((d) => validPath(d.p)).sort((a, b) => cmp(a.p, b.p)).slice(0, LIMITS.MAX_DOCS);
  const docPaths = docInput.map((d) => d.p);
  const headings = trimHeadings(docInput.map((d) => (d.headings || []).slice(0, LIMITS.MAX_HEADINGS_PER_DOC)), stats);

  const paths = records.map((r) => r.p);
  const fileIdx = new Map(paths.map((p, i) => [p, i]));
  const core = input.coreFiles || new Set();
  const flagsOf = (r) => (isGeneratedPath(r.p) ? FILE_FLAG.GENERATED : 0)
    | ((!r.d.length && r.s.length) || STYLE_LANGS.has(r.l) ? FILE_FLAG.STYLE : 0)
    | (core.has(r.p) ? FILE_FLAG.CORE : 0);

  const defRows = [];
  const firstRow = [];
  records.forEach((r, fi) => {
    firstRow.push(defRows.length);
    const base = defRows.length;
    for (const d of r.d) defRows.push([fi, d[0], d[1], d[2], d[3], toShort(d[4], d[0], r.l), d[6] >= 0 ? base + d[6] : -1, d[7], d[8]]);
  });
  const byName = new Map();
  defRows.forEach((d, row) => {
    if (core.has(paths[d[0]])) return; // core definitions answer lookups locally, never ranking edges
    push(byName, d[1], { row, file: d[0], kind: d[2] });
  });

  // edges and how each reference resolved (§5.2)
  let edges = [];
  const resolvedBy = [];
  records.forEach((r, fi) => {
    if (core.has(r.p)) { resolvedBy.push([]); return; }
    const refs = refsIn(r.r, (n) => byName.get(n) || [], (p) => fileIdx.get(p));
    const imports = new Set(r.imp.map((p) => fileIdx.get(p)).filter((x) => x !== undefined));
    const out = linkFile(fi, refs, { definitionsOf: (n) => byName.get(n) || [], imports, folderOf: (i) => folderOf(paths[i]), secondClass: isSecondClass(r.l) });
    edges.push(...out.edges.map((e) => ({ ...e, w: toMilli(e.w) })));
    resolvedBy.push(out.resolved);
  });
  const capped = capEdges(edges);
  edges = capped.edges;
  stats.dropped += capped.dropped;

  const flags = records.map(flagsOf);
  const r = globalRank(flags.map((f) => ({ flags: f })), edges);
  const graph = {
    kind: "graph", v: 1,
    files: records.map((rec, i) => [rec.p, rec.l, rec.pt, rec.n, rec.d.length, toRankMicro(r[i]), rec.b, rec.doc ? docPaths.indexOf(rec.doc.p) : -1, flags[i]]),
    parts: [...new Set(records.map((rec) => rec.pt).filter(Boolean))].sort(cmp),
    docPaths,
    recent: (input.recent || []).map(([p, i]) => [fileIdx.get(p), i]).filter(([f, i]) => f !== undefined && Number.isInteger(i) && i >= 0 && i <= 4),
  };
  const docsObjects = chunkRows(headings.map((h, i) => [i, h]).filter(([, h]) => h.length), (rows, part) => ({ kind: "docs", v: 1, part, docs: rows }));
  const defsObjects = chunkRows(defRows, (rows, part) => ({ kind: "defs", v: 1, part, rows }));
  const edgesObjects = chunkRows(edges.map((e) => [e.from, e.to, e.w, e.targets, e.how]), (rows, part) => ({ kind: "edges", v: 1, part, rows }));

  // files shards: records without `r`, each ≤ 256 KB, each shard ≤ 6 MB
  const nf = filesShardCount(records.length);
  const fileShards = Array.from({ length: nf }, () => []);
  for (const rec of records) {
    const { r: _local, ...cloud } = rec;
    const t = trimRecord(cloud, (d) => toShort(d[4], d[0], rec.l));
    stats.trimmed += t.trimmed;
    fileShards[shardOf(rec.p, nf)].push(t.record);
  }
  const filesObjects = fileShards.map((list, shard) => fitFilesShard(list, shard, nf, stats));

  // refs shards: every occurrence with its enclosing definition and where it resolved
  const names = new Map();
  records.forEach((rec, fi) => {
    const rows = defRows.slice(firstRow[fi], firstRow[fi] + rec.d.length);
    const enclosing = (line) => {
      let best = null;
      for (const d of rows) if (d[3] <= line && line <= d[4] && (!best || d[4] - d[3] <= best[4] - best[3])) best = d;
      return best ? best[1] : null;
    };
    for (const res of resolvedBy[fi]) {
      const [count, lines] = rec.r[res.name];
      const toFiles = [...new Set(res.targets.map((t) => defRows[t][0]))];
      const toPath = toFiles.length === 1 ? paths[toFiles[0]] : null;
      if (!names.has(res.name)) names.set(res.name, [0, []]);
      const entry = names.get(res.name);
      entry[0] += count;
      for (const line of lines) entry[1].push([rec.p, line, enclosing(line), res.how, toPath]);
    }
  });
  let refEntries = 0;
  for (const v of names.values()) {
    v[1].sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]);
    v[1] = v[1].slice(0, LIMITS.MAX_REFS_PER_NAME);
    refEntries += v[1].length;
  }
  const nr = refsShardCount(refEntries);
  const refShards = Array.from({ length: nr }, () => []);
  for (const [name, v] of [...names].sort((a, b) => cmp(a[0], b[0]))) refShards[shardOf(name, nr)].push([name, v]);
  const refsObjects = refShards.map((list, shard) => fitRefsShard(list, shard, nr));

  const objects = new Map();
  const put = (o) => { const { key } = encodeObject(o); objects.set(key, o); return key; };
  const tiers = { ts: 0, rx: 0, json: 0, scip: 0 };
  const langs = new Map();
  for (const rec of records) {
    tiers[rec.t === "inline" ? "rx" : rec.t]++;
    langs.set(rec.l, (langs.get(rec.l) || 0) + 1);
  }
  const dirtyAll = (input.dirtyPaths || []).filter(validPath);
  const manifest = {
    kind: "manifest", v: 1,
    scope: input.scope, commit: input.commit ?? null, branch: input.branch,
    dirty: dirtyAll.length, dirtyPaths: [...new Set(dirtyAll)].sort(cmp).slice(0, LIMITS.MAX_DIRTY_PATHS),
    builtAt: input.builtAt, agent: input.agent,
    tiers,
    langs: Object.fromEntries([...langs].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, LIMITS.MAX_LANGS)),
    counts: {
      files: records.length, defs: defRows.length,
      refs: records.reduce((n, rec) => n + Object.values(rec.r || {}).reduce((m, v) => m + v[0], 0), 0),
      edges: edges.length, docs: docPaths.length, styles: records.reduce((n, rec) => n + rec.s.length, 0),
    },
    stats,
    engine: ENGINE_VERSION,
    graph: put(graph),
    docs: docsObjects.map(put),
    defs: defsObjects.map(put),
    edges: edgesObjects.map(put),
    files: { n: nf, keys: filesObjects.map(put) },
    refs: { n: nr, keys: refsObjects.map(put) },
  };
  const manifestKey = put(manifest);
  return { manifestKey, manifest, objects };
}

/**
 * §10.2 "Over MAX_DEFS": non-exported members go first, then whole files in reverse keep order
 * (vendored or generated, then tests, then sources by descending path). Counted in `stats.dropped`.
 */
function capDefinitions(records, stats) {
  let total = records.reduce((n, r) => n + r.d.length, 0);
  if (total <= LIMITS.MAX_DEFS) return records;
  const out = records.map((r) => ({ ...r }));
  for (const r of out) {
    if (total <= LIMITS.MAX_DEFS) break;
    const keep = r.d.filter((d) => !(d[7] & FLAG.MEMBER && !(d[7] & FLAG.EXPORTED)));
    if (keep.length === r.d.length) continue;
    // a kept member's parent index must still point at the same definition
    const map = new Map();
    r.d.forEach((d, i) => { if (keep.includes(d)) map.set(i, map.size); });
    stats.dropped += r.d.length - keep.length;
    total -= r.d.length - keep.length;
    r.d = keep.map((d) => [d[0], d[1], d[2], d[3], d[4], d[5], map.has(d[6]) ? map.get(d[6]) : -1, d[7], d[8]]);
  }
  const order = out.map((r, i) => i).sort((a, b) => keepClass(out[b].p) - keepClass(out[a].p) || cmp(out[b].p, out[a].p));
  for (const i of order) {
    if (total <= LIMITS.MAX_DEFS) break;
    stats.dropped += out[i].d.length;
    total -= out[i].d.length;
    out[i] = { ...out[i], d: [] };
  }
  return out;
}

function trimHeadings(lists, stats) {
  let total = lists.reduce((n, h) => n + h.length, 0);
  let out = lists;
  for (const level of [4, 3]) {
    if (total <= LIMITS.MAX_HEADINGS) break;
    out = out.map((h) => h.filter((x) => x[1] < level));
    const now = out.reduce((n, h) => n + h.length, 0);
    stats.trimmed += total - now;
    total = now;
  }
  if (total > LIMITS.MAX_HEADINGS) {
    let left = LIMITS.MAX_HEADINGS;
    out = out.map((h) => {
      const keep = h.slice(0, Math.max(0, left));
      left -= keep.length;
      return keep;
    });
    stats.trimmed += total - LIMITS.MAX_HEADINGS;
  }
  return out;
}

/** A files shard over 6 MB: its largest records become path-only until it fits (§10.2). */
function fitFilesShard(list, shard, of, stats) {
  const recs = [...list];
  const make = () => ({ kind: "files", v: 1, shard, of, records: Object.fromEntries(recs.map((r) => [r.p, r])) });
  let o = make();
  while (utf8Length(canonical(o)) > LIMITS.MAX_OBJECT_BYTES) {
    let big = -1, size = -1;
    recs.forEach((r, i) => { const s = r.d.length || r.s.length ? utf8Length(canonical(r)) : 0; if (s > size) { size = s; big = i; } });
    if (size <= 0) break;
    recs[big] = { ...recs[big], d: [], s: [], imp: [], ext: [], doc: null };
    stats.trimmed++;
    o = make();
  }
  return o;
}

/** A refs shard over 6 MB lowers its per-name list cap 200 → 100 → 50 → 20; `total` stays exact. */
function fitRefsShard(list, shard, of) {
  const make = (cap) => ({ kind: "refs", v: 1, shard, of, names: Object.fromEntries(list.map(([n, v]) => [n, [v[0], v[1].slice(0, cap)]])) });
  for (const cap of [LIMITS.MAX_REFS_PER_NAME, 100, 50, 20]) {
    const o = make(cap);
    if (utf8Length(canonical(o)) <= LIMITS.MAX_OBJECT_BYTES || cap === 20) return o;
  }
  return make(20);
}
