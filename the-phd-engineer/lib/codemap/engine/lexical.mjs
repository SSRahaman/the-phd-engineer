/**
 * The lexical scorer (§6.4): BM25 over one document per definition, for `phd_code_search` and the
 * free-text part of `focus`. It answers "what is named"; PageRank answers "what it depends on".
 * The two are never fused [ripwire: fusion measured worse than either alone].
 *
 * Field weights, the definition boost, path penalties and per-file saturation follow semble's
 * published method; the name-segment vocabulary is codegraph's idea. Both re-implemented here.
 *
 * >>> RULE: the index reads only what every copy of a snapshot holds (the defs table and the
 * `files` shards), so the device and the server score the same query identically (invariant 4).
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { FILE_FLAG, LEXICAL } from "./contract.mjs";
import { nameSegments } from "./names.mjs";
import { cmp } from "./rank.mjs";

const TEST_PATH = [/(?:^|\/)(?:test|tests|__tests__|spec)\//, /\.(?:test|spec)\.[^/]+$/, /_test\.[^/]+$/];
const EXAMPLE_PATH = /(?:^|\/)(?:examples|fixtures|samples|demo)\//;
const GENERATED_PATH = [/(?:^|\/)(?:vendor|third_party|generated)\//, /\.gen\.[^/]+$/, /\.pb\.[^/]+$/];

/** A test file by its path (§6.4; also what "tests that reach it" counts as a test). */
export const isTestPath = (p) => TEST_PATH.some((re) => re.test(p));
export const isGeneratedPath = (p) => GENERATED_PATH.some((re) => re.test(p)) || /\.min\.[^/]+$/.test(p);

/** The path penalty of §6.4; the factors multiply when several apply. */
export function pathPenalty(path, fileFlags = 0) {
  let f = 1;
  if (isTestPath(path)) f *= LEXICAL.TEST_PENALTY;
  if (EXAMPLE_PATH.test(path)) f *= LEXICAL.EXAMPLE_PENALTY;
  if (path.endsWith(".d.ts")) f *= LEXICAL.DTS_PENALTY;
  if (isGeneratedPath(path) || fileFlags & FILE_FLAG.GENERATED) f *= LEXICAL.GENERATED_PENALTY;
  return f;
}

/** Lowercase word segments of free text or code (camelCase, snake_case, kebab-case, paths). */
export const tokenize = (text) => nameSegments(String(text ?? ""));

const termCounts = (tokens) => {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
};

/**
 * Build the index over a snapshot's live definitions. Signatures and doc lines come from the
 * records (`snap.allRecords()`); a record that cannot be read leaves its definitions with the
 * `short` form and no doc line, the same way on every copy.
 */
export function buildLexicon(snap) {
  const records = snap.allRecords();
  const docs = [];
  const df = new Map();
  let total = 0;
  for (const f of snap.files) {
    const rec = records.get(f.path);
    const recDefs = rec?.d || [];
    const pathTokens = tokenize(f.path);
    for (const row of snap.defsByFile[f.idx]) {
      const d = snap.defs[row];
      const t = recDefs.find((x) => x[0] === d.name && x[2] === d.line);
      const parent = d.parent >= 0 && snap.defs[d.parent] ? snap.defs[d.parent].name : "";
      const fields = {
        name: tokenize(d.name),
        parent: tokenize(parent),
        path: pathTokens,
        sig: tokenize(t ? t[4] : d.short),
        doc: tokenize(t ? t[5] : ""),
      };
      const tf = new Map();
      let len = 0;
      for (const [field, toks] of Object.entries(fields)) {
        const w = LEXICAL.FIELD[field];
        len += w * toks.length;
        for (const [term, c] of termCounts(toks)) tf.set(term, (tf.get(term) || 0) + w * c);
      }
      for (const term of tf.keys()) df.set(term, (df.get(term) || 0) + 1);
      docs.push({ row, tf, len, sig: t ? t[4] : null });
      total += len;
    }
  }
  return { docs, df, avg: docs.length ? total / docs.length : 1, n: docs.length };
}

/**
 * The definitions that match `query`, best first, at most 3 per file (§6.4 saturation).
 * @param {object} lex from `buildLexicon`
 * @param {{ kind?: string, path?: string, max?: number, inScope?: (fileIdx: number) => boolean }} opts
 * @returns {Array<{ row: number, score: number, sig: string | null }>}
 */
export function searchDefs(snap, lex, query, { kind = "any", path = "", max = 20, inScope = () => true } = {}) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) return [];
  const raw = new Set(String(query).toLowerCase().split(/\s+/).filter(Boolean));
  const { K1, B } = LEXICAL;
  const idf = new Map(terms.map((t) => {
    const n = lex.df.get(t) || 0;
    return [t, Math.log(1 + (lex.n - n + 0.5) / (n + 0.5))];
  }));
  const scored = [];
  for (const doc of lex.docs) {
    const d = snap.defs[doc.row];
    if (!d || d.stale) continue;
    if (kind !== "any" && d.kind !== kind) continue;
    const f = snap.files[d.file];
    if (path && !f.path.startsWith(path)) continue;
    if (!inScope(d.file)) continue;
    let s = 0;
    for (const t of terms) {
      const tf = doc.tf.get(t);
      if (!tf) continue;
      s += idf.get(t) * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * doc.len / lex.avg));
    }
    if (s <= 0) continue;
    if (raw.has(d.name.toLowerCase())) s *= LEXICAL.EXACT_NAME;
    if (LEXICAL.BOOSTED_KINDS.includes(d.kind)) s *= LEXICAL.KIND_BOOST;
    s *= pathPenalty(f.path, f.flags);
    scored.push({ row: doc.row, score: s, sig: doc.sig });
  }
  scored.sort((a, b) => b.score - a.score || cmp(snap.files[snap.defs[a.row].file].path, snap.files[snap.defs[b.row].file].path) || snap.defs[a.row].line - snap.defs[b.row].line);
  const perFile = new Map();
  const out = [];
  for (const hit of scored) {
    const file = snap.defs[hit.row].file;
    const n = perFile.get(file) || 0;
    if (n >= LEXICAL.PER_FILE) continue;
    perFile.set(file, n + 1);
    out.push(hit);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The top files for free text (the `focus` seed of §6.2): each file's best definition score,
 * normalised so the best file is 1. → `[fileIdx, score]`, at most `n`.
 */
export function topFiles(snap, lex, text, n = 10) {
  const hits = searchDefs(snap, lex, text, { max: Number.MAX_SAFE_INTEGER });
  const best = new Map();
  for (const h of hits) {
    const f = snap.defs[h.row].file;
    if (!best.has(f)) best.set(f, h.score);
  }
  const top = [...best.entries()].slice(0, n);
  const max = top.length ? top[0][1] : 1;
  return top.map(([f, s]) => [f, s / max]);
}
