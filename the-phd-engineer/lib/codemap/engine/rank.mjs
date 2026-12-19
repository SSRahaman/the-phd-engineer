/**
 * The file graph and its ranking (§5.2, §6.1–§6.3): which file's references point at which
 * definitions and how strongly, personalised PageRank over those edges, and the split of a file's
 * rank onto its definitions.
 *
 * Ideas from aider's repo map (referencer → definer edges weighted `sqrt(nrefs)`, personalised
 * PageRank, rank split onto definitions) and ripwire (the resolution ladder, the softened name
 * prior, dangling mass sent back to the teleport vector, deterministic ties). Both are Apache-2.0;
 * the algorithms are re-implemented here from their descriptions, not translated.
 *
 * >>> RULE: deterministic. Edges are visited in (from, to) order and summed in Float64, so the
 * same graph ranks to the same bits on every machine; ties break by path, then line.
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { FILE_FLAG, HOW, LIMITS, PAGERANK, PRIOR, SEED, W_RES, isMemberKind } from "./contract.mjs";

// ---- §5.2 the name prior and the edge weight --------------------------------------------------

/** "Specific" for the prior: 8+ chars and camelCase, PascalCase with 2+ humps, or snake_case. */
export function isSpecificName(n) {
  const s = String(n);
  if (s.length < 8) return false;
  return /[a-z][A-Z]/.test(s) || /^[A-Z](?=.*[a-z]).*[A-Z]/.test(s) || /[^_]_[^_]/.test(s);
}

/**
 * spec(n) of §5.2: ×SPECIFIC for a specific name, ×0.5 for a leading `_`, ×0.5 when more than 5
 * files define it (not on import / string / scip edges, where the reference is pinned), ×0.1 when
 * 16 or more do. The factors multiply. `specific` is a parameter only so the rank check can
 * compare ×1.7 with aider's ×10 (§5.2 decision rule); nothing else passes it.
 */
export function specPrior(name, definerFiles, how, { specific = PRIOR.SPECIFIC } = {}) {
  let f = 1;
  if (isSpecificName(name)) f *= specific;
  if (String(name).startsWith("_")) f *= PRIOR.UNDERSCORE;
  const pinned = how === "import" || how === "string" || how === "scip";
  if (!pinned && definerFiles > PRIOR.COMMON_FILES) f *= PRIOR.COMMON;
  if (definerFiles >= PRIOR.VERY_COMMON_FILES) f *= PRIOR.VERY_COMMON;
  return f;
}

const HOW_RANK = new Map(HOW.map((h, i) => [h, i]));
const stronger = (a, b) => (HOW_RANK.get(a) <= HOW_RANK.get(b) ? a : b);

/**
 * The edges one referencing file contributes (§5.2 steps 1–4).
 *
 * @param {number} from the referencing file's index
 * @param {Array<{name: string, count: number, member: boolean, how?: "string"|"scip", targets?: number[]}>} refs
 *   what the file references; `how` + `targets` (definition rows) pin a framework string or a SCIP link
 * @param {object} ctx
 * @param {(name: string) => Array<{row: number, file: number, kind: string}>} ctx.definitionsOf every definition named `name`
 * @param {Set<number>} ctx.imports the files `from` imports (resolved, barrels followed)
 * @param {Map<string, Set<number>>} [ctx.importedNames] name → files it is imported from, when the extractor knows
 * @param {(file: number) => string} ctx.folderOf
 * @param {boolean} [ctx.secondClass] the referencing file's language has no local-binding filter
 * @param {object} [opts] `{ specific }` for the rank check only
 * @returns {{ edges: Array<{from, to, w, targets: number[], how}>, resolved: Array<{name, member, how, targets: number[]}> }}
 *   `resolved` says, per referenced name, how it resolved and to which definitions (`local` for the
 *   file's own); declined names are absent. The refs shards are built from it.
 */
export function linkFile(from, refs, ctx, opts = {}) {
  const byTo = new Map();
  const resolved = [];
  const myFolder = ctx.folderOf(from);
  const add = (to, w, rows, how) => {
    let e = byTo.get(to);
    if (!e) { e = { from, to, w: 0, targets: new Set(), how }; byTo.set(to, e); }
    e.w += w;
    for (const r of rows) e.targets.add(r);
    e.how = stronger(e.how, how);
  };
  for (const ref of refs) {
    const member = !!ref.member;
    const all = ctx.definitionsOf(ref.name) || [];
    // §5.2 step 1, the kind rule: a member reference matches only member kinds, a bare one only the rest
    const D = all.filter((d) => isMemberKind(d.kind) === member);
    if (!D.length) continue;
    const files = new Set(D.map((d) => d.file)).size;
    const c = Math.sqrt(Math.max(1, ref.count));
    const m = member ? PRIOR.MEMBER : 1;
    const second = ctx.secondClass ? PRIOR.SECOND_CLASS : 1;
    const spec = (how) => specPrior(ref.name, files, how, opts);
    const perFile = (defs, how, wRes, mult) => {
      const groups = groupByFile(defs);
      for (const [to, rows] of groups) if (to !== from) add(to, c * wRes * spec(how) * mult, rows, how);
      resolved.push({ name: ref.name, member, how, targets: defs.map((d) => d.row) });
    };

    if ((ref.how === "scip" || ref.how === "string") && ref.targets?.length) {
      const pinned = D.filter((d) => ref.targets.includes(d.row));
      if (pinned.length) { perFile(pinned, ref.how, W_RES[ref.how], m); continue; }
    }
    const fromFiles = ctx.importedNames?.get(ref.name) || ctx.imports;
    const imported = D.filter((d) => d.file !== from && fromFiles?.has(d.file));
    if (imported.length) { perFile(imported, "import", W_RES.import, m); continue; }
    const own = D.filter((d) => d.file === from);
    if (own.length) { resolved.push({ name: ref.name, member, how: "local", targets: own.map((d) => d.row) }); continue; }
    const near = D.filter((d) => ctx.folderOf(d.file) === myFolder);
    if (near.length) {
      for (const d of near) add(d.file, c * (W_RES.dir / near.length) * spec("dir") * m * second, [d.row], "dir");
      resolved.push({ name: ref.name, member, how: "dir", targets: near.map((d) => d.row) });
      continue;
    }
    if (D.length === 1) { perFile(D, "unique", W_RES.unique, m * second); continue; }
    if (D.length <= LIMITS.MAX_NAME_DEFINERS) {
      for (const d of D) add(d.file, c * (W_RES.name / D.length) * spec("name") * m * second, [d.row], "name");
      resolved.push({ name: ref.name, member, how: "name", targets: D.map((d) => d.row) });
    }
    // more than 16 definitions: declined, no edge
  }
  const edges = [...byTo.values()]
    .sort((a, b) => a.to - b.to)
    .map((e) => ({ from, to: e.to, w: e.w, targets: [...e.targets].sort((a, b) => a - b).slice(0, LIMITS.MAX_EDGE_TARGETS), how: e.how }));
  return { edges, resolved };
}

function groupByFile(defs) {
  const g = new Map();
  for (const d of defs) {
    if (!g.has(d.file)) g.set(d.file, []);
    g.get(d.file).push(d.row);
  }
  return g;
}

/** A weight as stored: ×1000, an integer, never 0 for an edge that exists. */
export const toMilli = (w) => Math.max(1, Math.round(w * 1000));

/**
 * §5.2 step 5: at most `max` edges, the lowest weights dropped first (ties: the later (from, to)
 * goes first). Returns the kept edges in (from, to) order and how many were dropped.
 */
export function capEdges(edges, max = LIMITS.MAX_EDGES) {
  const order = (a, b) => a.from - b.from || a.to - b.to;
  if (edges.length <= max) return { edges: [...edges].sort(order), dropped: 0 };
  const kept = [...edges].sort((a, b) => b.w - a.w || order(a, b)).slice(0, max).sort(order);
  return { edges: kept, dropped: edges.length - max };
}

// ---- §6.1 personalised PageRank ---------------------------------------------------------------

/**
 * Power iteration with damping 0.85, at most 100 rounds, stopping when the L1 change is below 1e-6.
 * Dangling mass (files with no outgoing edge) goes back to `p`, not to a uniform vector [ripwire].
 * @param {number} n nodes
 * @param {Array<{from: number, to: number, w: number}>} edges sorted by (from, to)
 * @param {Float64Array} p the teleport vector, summing to 1
 */
export function pagerank(n, edges, p) {
  const out = new Float64Array(n);
  for (const e of edges) out[e.from] += e.w;
  let r = Float64Array.from(p);
  for (let iter = 0; iter < PAGERANK.MAX_ITER; iter++) {
    const next = new Float64Array(n);
    let dangling = 0;
    for (let i = 0; i < n; i++) if (out[i] === 0) dangling += r[i];
    for (const e of edges) next[e.to] += PAGERANK.DAMPING * r[e.from] * e.w / out[e.from];
    const back = PAGERANK.DAMPING * dangling + (1 - PAGERANK.DAMPING);
    for (let i = 0; i < n; i++) next[i] += back * p[i];
    let diff = 0;
    for (let i = 0; i < n; i++) diff += Math.abs(next[i] - r[i]);
    r = next;
    if (diff < PAGERANK.TOLERANCE) break;
  }
  return r;
}

/**
 * The teleport vector from seed weights. With no seed it is uniform over the files that may be
 * ranked (not style-only, not a core app); with none of those, uniform over all.
 * @param {number} n
 * @param {Map<number, number>} weights file → weight
 * @param {(i: number) => boolean} [rankable]
 */
export function teleport(n, weights, rankable = () => true) {
  const p = new Float64Array(n);
  let sum = 0;
  for (const [i, w] of weights || []) if (i >= 0 && i < n && w > 0) { p[i] += w; sum += w; }
  if (sum > 0) { for (let i = 0; i < n; i++) p[i] /= sum; return p; }
  let k = 0;
  for (let i = 0; i < n; i++) if (rankable(i)) k++;
  for (let i = 0; i < n; i++) p[i] = k ? (rankable(i) ? 1 / k : 0) : 1 / n;
  return p;
}

const rankableFile = (flags) => !(flags & (FILE_FLAG.STYLE | FILE_FLAG.CORE));

/**
 * The unseeded rank of every file, as the graph stores it (`rankMicro = round(r × 1e9)`).
 * @param {Array<{flags: number}>} files
 * @param {Array<{from, to, w}>} edges sorted by (from, to)
 */
export function globalRank(files, edges) {
  const p = teleport(files.length, null, (i) => rankableFile(files[i].flags));
  return pagerank(files.length, edges, p);
}
export const toRankMicro = (r) => Math.round(r * 1e9);

// ---- §6.2 seeds -------------------------------------------------------------------------------

/**
 * Seed weights (the vector `p` before normalising, §6.2). Every input is optional:
 * `paths` (file indexes named in the prompt or `focus`, 50 each), `names` (names mentioned: 10
 * split over the files defining each), `dirty` and `touched` (1 each), `recent` ([file, i] pairs:
 * 0.7^i), `partFiles` (files under the cwd's part: 0.3 split), `focusText` ([file, normalised
 * score] from the lexical scorer: 5 × score, top 10).
 * @param {(name: string) => number[]} definerFiles the distinct files defining a name
 */
export function seedWeights(s, definerFiles) {
  const w = new Map();
  const put = (i, x) => { if (Number.isInteger(i) && i >= 0 && x > 0) w.set(i, (w.get(i) || 0) + x); };
  for (const i of s.paths || []) put(i, SEED.PATH);
  for (const name of s.names || []) {
    const files = definerFiles(name);
    for (const i of files) put(i, SEED.NAME / files.length);
  }
  for (const i of s.dirty || []) put(i, SEED.DIRTY);
  for (const i of s.touched || []) put(i, SEED.TOUCHED);
  for (const [i, k] of s.recent || []) if (k >= 0 && k < SEED.RECENT_COMMITS) put(i, SEED.RECENT_BASE ** k);
  const part = s.partFiles || [];
  for (const i of part) put(i, SEED.PART / part.length);
  for (const [i, score] of (s.focusText || []).slice(0, SEED.FOCUS_TEXT_FILES)) put(i, SEED.FOCUS_TEXT * score);
  return w;
}

// ---- §6.3 file rank → definition score ----------------------------------------------------------

/**
 * score(d) += r[F] × w(F→G) / out[F] / |targets| for every edge and target; definitions in seed
 * files also get r[F] × 0.1 / defs(F), exported ones counted twice (they feed "Working set").
 * @param {{ defs: Array<object|null>, defsByFile: number[][], edges: Array<{from, to, w, targets}>, out: Float64Array }} g
 * @param {Float64Array} r
 * @param {Set<number>} [seedFiles]
 * @returns {Float64Array} one score per definition row
 */
export function defScores(g, r, seedFiles = new Set()) {
  const score = new Float64Array(g.defs.length);
  for (const e of g.edges) {
    if (!e.targets.length || !g.out[e.from]) continue;
    const share = r[e.from] * e.w / g.out[e.from] / e.targets.length;
    for (const t of e.targets) if (g.defs[t]) score[t] += share;
  }
  for (const f of seedFiles) {
    const rows = (g.defsByFile[f] || []).filter((row) => g.defs[row]);
    const units = rows.reduce((n, row) => n + (g.defs[row].flags & 1 ? 2 : 1), 0);
    if (!units) continue;
    for (const row of rows) score[row] += r[f] * SEED.SEED_FILE_SHARE * (g.defs[row].flags & 1 ? 2 : 1) / units;
  }
  return score;
}

/** Definition rows ordered by score descending, then path, then line [ripwire deterministic ties]. */
export function orderByScore(rows, score, pathOf, lineOf) {
  return [...rows].sort((a, b) => score[b] - score[a] || cmp(pathOf(a), pathOf(b)) || lineOf(a) - lineOf(b) || a - b);
}
export const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
