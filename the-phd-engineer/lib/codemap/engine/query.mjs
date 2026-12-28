/**
 * Answers (§7, §11): what each tool, hosted view and hook says, as JSON (§14.4) and as text.
 *
 * Every function takes a loaded snapshot (`snapshot.mjs`), the arguments, and a context the
 * caller fills in: `{ project, source: "local" | "uploaded", device, now, note, dirty }`. The engine
 * never asks a clock, a disk or the network; that is how the device and the server produce the
 * same text from the same snapshot (invariant 4).
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { BUDGETS, FILE_FLAG } from "./contract.mjs";
import { isSpecificWord, nameSegments, parseCandidate, parseNamePath, printableText, promptCandidates, STOPWORDS } from "./names.mjs";
import { cmp, defScores, orderByScore, pagerank, seedWeights, teleport } from "./rank.mjs";
import { buildLexicon, isTestPath, searchDefs, topFiles } from "./lexical.mjs";
import { baseName, folderOf, notRanked } from "./snapshot.mjs";
import { looksSecret } from "./secrets.mjs";
import { READ_RULE, capText, checkoutNote, count, headerText, hookLines, noMapText, packRows, sha8, staleNote, toolRow } from "./render.mjs";
import { checkArgs } from "./tools.mjs";

export { checkoutNote, noMapText, staleNote };

const live = (snap, row) => {
  const d = snap.defs[row];
  return d && !d.stale ? d : null;
};
const safe = (s, max = 300) => printableText(String(s ?? "")).slice(0, max);

/** §14.4 Header from the manifest and the caller's context. */
export function makeHeader(snap, ctx = {}, part = null) {
  const m = snap.manifest;
  return {
    project: safe(ctx.project || "project", 200),
    scope: m.scope,
    app: m.scope.startsWith("app.") ? m.scope.slice(4) : null,
    part: part ?? ctx.part ?? null,
    commit: m.commit || "",
    branch: m.branch,
    dirty: Number.isSafeInteger(ctx.dirty) ? ctx.dirty : m.dirty,
    source: ctx.source === "local" ? "local" : "uploaded",
    builtAt: m.builtAt,
    device: ctx.device ? safe(ctx.device, 60) : null,
    note: ctx.note || null,
    files: m.counts.files,
    defs: m.counts.defs,
  };
}
const now = (snap, ctx) => (Number.isFinite(ctx?.now) ? ctx.now : Date.parse(snap.manifest.builtAt));

/** A part filter for `app` when the project has parts and `app` is one of them (§9.3). */
function partScope(snap, app) {
  if (!app || !snap.parts.includes(app)) return { part: null, inScope: () => true };
  return { part: app, inScope: (fi) => snap.files[fi].part === app };
}

/** The record tuple of a definition (for `sig` and `doc`), or null. */
function tupleOf(snap, d) {
  const rec = snap.record(snap.files[d.file].path);
  return rec?.d?.find((t) => t[0] === d.name && t[2] === d.line && t[1] === d.kind) || null;
}

/** §14.4 SymbolHit for a definition row. */
export function symbolHit(snap, d) {
  const f = snap.files[d.file];
  const t = tupleOf(snap, d);
  return {
    path: f.path, line: d.line, end: d.end, kind: d.kind, name: d.name, qualified: snap.qualified(d),
    sig: t ? t[4] : d.short, doc: t ? t[5] : null, docRef: snap.docRefOf(d),
    usedBy: snap.usersOf(d.row).length, part: f.part,
    ...(f.flags & FILE_FLAG.CORE && f.part ? { core: f.part } : {}),
  };
}

const rankOrder = (snap) => (a, b) => {
  const fa = snap.files[snap.defs[a].file];
  const fb = snap.files[snap.defs[b].file];
  return fb.rank - fa.rank || cmp(fa.path, fb.path) || snap.defs[a].line - snap.defs[b].line || a - b;
};

// ---- matching names (§11.1 name paths, cclsp order) -----------------------------------------------

const STAGE_LABEL = { ci: "case-insensitive", prefix: "prefix", substring: "substring" };
const compact = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function segmentPrefix(name, q) {
  const segs = nameSegments(name);
  for (let i = 0; i < segs.length; i++) if (segs.slice(i).join("").startsWith(q)) return true;
  return false;
}

/**
 * The definitions a symbol argument names. Stages: exact, then case-insensitive, then a prefix of
 * a name segment, then a substring; the first stage with a hit wins. → `{ stage, rows, otherKinds }`;
 * `otherKinds` is set when the exact or case-insensitive stage found the name but not of `kind`.
 */
export function matchDefs(snap, raw, { kind = "any", path = "", inScope = () => true } = {}) {
  const np = parseNamePath(raw);
  const fits = (d) => (!path || snap.files[d.file].path.startsWith(path)) && inScope(d.file);
  const ofKind = (d) => kind === "any" || d.kind === kind;
  if (np.type === "line") {
    const fi = snap.resolvePath(np.path);
    const d = fi >= 0 ? snap.defAt(fi, np.line) : null;
    return { stage: "exact", rows: d && !d.stale ? [d.row] : [], otherKinds: null };
  }
  let { name, parents, topLevel } = np;
  const shape = (d) => {
    if (topLevel && d.parent >= 0) return false;
    if (!parents.length) return true;
    const chain = snap.parentNames(d);
    return parents.every((p, i) => chain[parents.length - 1 - i] === p);
  };
  const all = () => snap.defs.filter((d) => d && !d.stale);
  const rowsOf = (list) => (list || []).map((r) => snap.defs[r]).filter((d) => d && !d.stale);
  const q = name.toLowerCase();
  const stages = [
    ["exact", () => rowsOf(snap.byName.get(name))],
    ["ci", () => rowsOf(snap.byLower.get(q))],
    ["prefix", () => { const c = compact(name); return c ? all().filter((d) => segmentPrefix(d.name, c)) : []; }],
    ["substring", () => all().filter((d) => d.name.toLowerCase().includes(q))],
  ];
  // `Parent.name` / `Parent::name` / `Parent#name` when no definition is literally named so
  // (a Frappe api's dotted name is a real name, so the literal lookup comes first)
  if (!parents.length && !topLevel && !snap.byName.has(name)) {
    const m = name.match(/^(.+?)(?:\.|::|#)([^.:#]+)$/);
    if (m && snap.byName.has(m[2])) { parents = [m[1].split(/\.|::|#/).pop()]; name = m[2]; stages[0][1] = () => rowsOf(snap.byName.get(name)); }
  }
  for (const [stage, find] of stages) {
    const found = find().filter((d) => shape(d) && fits(d));
    if (!found.length) continue;
    const rows = found.filter(ofKind).map((d) => d.row).sort(rankOrder(snap));
    if (rows.length) return { stage, rows, otherKinds: null };
    if (stage === "exact" || stage === "ci") return { stage, rows: [], otherKinds: found.map((d) => d.row).sort(rankOrder(snap)) };
  }
  return { stage: "exact", rows: [], otherKinds: null };
}

/** Style names (kind "style"): from the records' `s` tables, the same stages. */
function matchStyles(snap, name, { path = "", inScope = () => true } = {}) {
  const all = [];
  for (const [p, rec] of snap.allRecords()) {
    const fi = snap.byPath.get(p);
    if (fi === undefined || (path && !p.startsWith(path)) || !inScope(fi)) continue;
    for (const s of rec.s || []) all.push({ path: p, fi, name: s[0], kind: s[1], line: s[2] });
  }
  const q = name.toLowerCase();
  for (const [stage, test] of [["exact", (s) => s.name === name], ["ci", (s) => s.name.toLowerCase() === q], ["prefix", (s) => s.name.toLowerCase().replace(/^(?:--|[.#])/, "").startsWith(q.replace(/^(?:--|[.#])/, ""))], ["substring", (s) => s.name.toLowerCase().includes(q)]]) {
    const hits = all.filter(test).sort((a, b) => snap.files[b.fi].rank - snap.files[a.fi].rank || cmp(a.path, b.path) || a.line - b.line);
    if (hits.length) return { stage, hits };
  }
  return { stage: "exact", hits: [] };
}

// ---- phd_find_symbol -----------------------------------------------------------------------------------

export function answerSymbol(snap, args, ctx = {}) {
  const { part, inScope } = partScope(snap, args.app);
  const header = makeHeader(snap, ctx, part);
  const name = safe(args.name);
  const max = args.max ?? 10;
  const kind = args.kind || "any";
  let stage, hits, otherKinds = null, total;
  if (kind === "style") {
    const m = matchStyles(snap, name, { path: args.path || "", inScope });
    stage = m.stage;
    total = m.hits.length;
    hits = m.hits.map((s) => ({ path: s.path, line: s.line, end: s.line, kind: s.kind, name: s.name, qualified: s.name, sig: s.name, doc: null, docRef: null, usedBy: 0, part: snap.files[s.fi].part }));
  } else {
    const m = matchDefs(snap, args.name, { kind, path: args.path || "", inScope });
    stage = m.stage;
    total = m.rows.length;
    hits = m.rows.map((r) => symbolHit(snap, snap.defs[r]));
    if (m.otherKinds) otherKinds = m.otherKinds.slice(0, 5).map((r) => { const d = snap.defs[r]; return { kind: d.kind, path: snap.files[d.file].path, line: d.line }; });
  }
  const shown = hits.slice(0, max);
  const moreBy = new Map();
  for (const h of hits.slice(max)) moreBy.set(h.path, (moreBy.get(h.path) || 0) + 1);
  const json = { header, stage, hits: shown, more: [...moreBy].map(([path, count]) => ({ path, count })), ...(otherKinds ? { otherKinds } : {}) };

  const lines = [headerText(header, now(snap, ctx))];
  if (otherKinds) {
    lines.push(`No ${kind} named ${name}; other kinds: ${otherKinds.map((o) => `${o.kind} at ${o.path}:${o.line}`).join(", ")}`);
  } else if (!shown.length) {
    lines.push(`No definition named ${name} in the map (@${sha8(header.commit)}). Try phd_code_search("${name}").`);
  } else {
    lines.push(`${count(total, "definition")} of ${name}${stage === "exact" ? "" : ` — no exact match; showing ${STAGE_LABEL[stage]} matches`}`);
    for (const h of shown) {
      lines.push(toolRow(h) + (h.core ? ` (core app ${h.core})` : ""));
      if (h.doc) lines.push(`  doc: ${h.doc}`);
      if (h.docRef) lines.push(`  explained in ${h.docRef.path}:${h.docRef.line}${h.docRef.heading ? ` (${h.docRef.heading})` : ""}`);
      if (h.usedBy > 0) lines.push(`  used by ${count(h.usedBy, "file")} (phd_find_refs)`);
    }
    if (json.more.length) lines.push(`${total - shown.length} more in: ${json.more.map((x) => `${x.path} (${x.count})`).join(", ")} — pass path or kind to narrow`);
  }
  return { json, text: capText(lines) };
}

// ---- phd_find_refs ----------------------------------------------------------------------------------

/** The refs-shard entries that point at definition `d` (its file, or an ambiguous name match). */
function refsTo(snap, d) {
  const got = snap.refsOf(d.name);
  if (!got) return null;
  const [total, entries] = got;
  const path = snap.files[d.file].path;
  const mine = entries.filter((e) => e[4] === path || e[4] === null);
  const definers = snap.definerFiles(d.name).length;
  return { total: definers <= 1 ? Math.max(total, mine.length) : mine.length, entries: mine };
}

export function answerRefs(snap, args, ctx = {}) {
  const { part, inScope } = partScope(snap, args.app);
  const header = makeHeader(snap, ctx, part);
  const name = safe(args.symbol);
  const lines = [headerText(header, now(snap, ctx))];
  const m = matchDefs(snap, args.symbol, { kind: args.kind || "any", path: args.path || "" });
  if (!m.rows.length) {
    lines.push(`No definition named ${name} in the map (@${sha8(header.commit)}). Try phd_code_search("${name}").`);
    return { json: null, text: capText(lines) };
  }
  const d = snap.defs[m.rows[0]];
  const got = refsTo(snap, d) || { total: 0, entries: [] };
  const entries = got.entries.filter((e) => { const fi = snap.byPath.get(e[0]); return fi === undefined || inScope(fi); });
  const byHow = {};
  for (const e of entries) byHow[e[3]] = (byHow[e[3]] || 0) + 1;
  const byFile = new Map();
  for (const e of entries) {
    if (!byFile.has(e[0])) byFile.set(e[0], []);
    byFile.get(e[0]).push({ line: e[1], enclosing: e[2], how: e[3] });
  }
  const rankOf = (p) => snap.files[snap.byPath.get(p)]?.rank ?? -1;
  const order = [...byFile.keys()].sort((a, b) => rankOf(b) - rankOf(a) || cmp(a, b));
  const max = args.max ?? 30;
  const files = [];
  let left = max;
  let more = 0;
  const moreFiles = new Set();
  for (const p of order) {
    const rows = byFile.get(p).sort((a, b) => a.line - b.line);
    if (left <= 0) { more += rows.length; moreFiles.add(p); continue; }
    const take = rows.slice(0, left);
    files.push({ path: p, rows: take });
    left -= take.length;
    if (take.length < rows.length) { more += rows.length - take.length; moreFiles.add(p); }
  }
  const alsoRows = m.rows.slice(1, 4);
  const also = alsoRows.map((r) => symbolHit(snap, snap.defs[r]));
  const def = symbolHit(snap, d);
  const json = { header, def, total: got.total, byHow, files, more, also };

  const c = (...hows) => hows.reduce((n, h) => n + (byHow[h] || 0), 0);
  lines.push(`${d.name} — ${def.path}:${def.line}-${def.end} (${def.kind}). ${count(got.total, "reference")} in ${count(byFile.size, "file")} (import ${c("import", "scip")}, same folder ${c("dir", "local")}, string ${c("string")}, name only ${c("unique", "name")}) — matched by name, not type-checked; read a line to confirm.`);
  for (const f of files) {
    lines.push(f.path);
    for (const r of f.rows) lines.push(`  ${r.line}  ${r.enclosing ? `in ${r.enclosing}  ` : ""}[${r.how}]`);
  }
  if (more > 0) lines.push(`… ${more} more in ${count(moreFiles.size, "file")} — pass path: "<folder>" or a larger max`);
  alsoRows.forEach((r, i) => {
    lines.push(`Also defined at ${also[i].path}:${also[i].line} (${refsTo(snap, snap.defs[r])?.total ?? 0} refs) — pass path to choose.`);
  });
  return { json, text: capText(lines) };
}

// ---- file relations ---------------------------------------------------------------------------------

/** Test files with an edge into the file, or into a file that has one into it (depth ≤ 2). */
export function testsReaching(snap, fi) {
  const out = new Set();
  for (const i of snap.inBy[fi]) {
    const g = snap.edges[i].from;
    if (isTestPath(snap.files[g].path)) out.add(g);
    for (const j of snap.inBy[g]) {
      const h = snap.edges[j].from;
      if (h !== fi && isTestPath(snap.files[h].path)) out.add(h);
    }
  }
  return [...out].map((i) => snap.files[i].path).sort(cmp);
}

const stem = (p) => baseName(p).split(".")[0];
/** Same folder, same base name before the first dot (§5.3): `X.tsx`, `X.md`, `X.test.ts`, `a.h`/`a.cpp`, `dt.json`/`dt.py`. */
export function siblingsOf(snap, path) {
  const dir = folderOf(path);
  const s = stem(path);
  const all = [...snap.files.map((f) => f.path), ...snap.docPaths];
  return [...new Set(all.filter((p) => p !== path && folderOf(p) === dir && stem(p) === s))].sort(cmp);
}

/** Files using `fi` with the names they use and how often (refs shards; edge targets when unread). */
function usersOfFile(snap, fi) {
  const path = snap.files[fi].path;
  const by = new Map();
  for (const i of snap.inBy[fi]) {
    const e = snap.edges[i];
    const p = snap.files[e.from].path;
    const names = [...new Set(e.targets.map((t) => live(snap, t)?.name).filter(Boolean))];
    by.set(p, { path: p, names, count: 0, rank: snap.files[e.from].rank });
  }
  for (const row of snap.defsByFile[fi]) {
    const got = refsTo(snap, snap.defs[row]);
    for (const e of got?.entries || []) if (e[0] !== path && by.has(e[0])) by.get(e[0]).count++;
  }
  for (const u of by.values()) if (!u.count) u.count = u.names.length;
  return [...by.values()].sort((a, b) => b.count - a.count || b.rank - a.rank || cmp(a.path, b.path));
}

function usesOfFile(snap, fi) {
  return snap.outBy[fi].map((i) => snap.edges[i])
    .map((e) => ({ path: snap.files[e.to].path, names: [...new Set(e.targets.map((t) => live(snap, t)?.name).filter(Boolean))], w: e.w, rank: snap.files[e.to].rank }))
    .sort((a, b) => b.w - a.w || b.rank - a.rank || cmp(a.path, b.path));
}

const NOT_MAPPED = (path, commit) => `Not in the map: ${path} — ignored (.gitignore/.phdignore), too large, not a mapped language, or new since @${sha8(commit)}. Read it directly.`;

// ---- phd_file_outline -------------------------------------------------------------------------------

export function answerOutline(snap, args, ctx = {}) {
  const header = makeHeader(snap, ctx);
  const lines = [headerText(header, now(snap, ctx))];
  const fi = snap.resolvePath(args.path);
  if (fi < 0) {
    lines.push(NOT_MAPPED(safe(args.path, 512), header.commit));
    return { json: null, text: capText(lines) };
  }
  const f = snap.files[fi];
  const rec = snap.record(f.path);
  const depth = args.depth ?? 2;
  const rows = snap.defsByFile[fi].map((r) => snap.defs[r]);
  const kids = new Map();
  for (const d of rows) {
    const p = d.parent >= 0 && live(snap, d.parent) ? d.parent : -1;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(d);
  }
  const tree = (parent, level) => (level > depth ? [] : (kids.get(parent) || []).map((d) => ({ line: d.line, end: d.end, kind: d.kind, name: d.name, short: d.short, children: tree(d.row, level + 1) })));
  const outline = tree(-1, 1);
  const doc = rec?.doc ? { path: rec.doc.p, line: rec.doc.ln, heading: rec.doc.h } : f.docIdx >= 0 ? { path: snap.docPaths[f.docIdx], line: 1, heading: null } : null;
  const usedBy = usersOfFile(snap, fi);
  const tests = testsReaching(snap, fi);
  const json = {
    header, path: f.path, lang: f.lang, lines: f.lines, tier: rec?.t || "rx", doc,
    imports: rec?.imp || [], rows: outline,
    styles: (rec?.s || []).map((s) => ({ line: s[2], kind: s[1], name: s[0] })),
    usedBy: usedBy.map(({ path, count, names }) => ({ path, count, names })),
    tests, siblings: siblingsOf(snap, f.path),
  };
  const pattern = json.tier === "rx" || json.tier === "inline";
  lines.push(`${f.path} · ${f.lang} · ${count(f.lines, "line")} · ${count(rows.length, "definition")}${doc ? ` · doc ${doc.path}:${doc.line}${doc.heading ? ` "${doc.heading}"` : ""}` : ""}${pattern ? " · parsed by pattern" : ""}`);
  if (json.imports.length) lines.push(`imports: ${json.imports.slice(0, 10).join(", ")}${json.imports.length > 10 ? `, … +${json.imports.length - 10}` : ""}`);
  const walk = (list, indent) => {
    for (const r of list) {
      lines.push(`${indent}${r.line}-${r.end} ${r.kind} ${r.short}`);
      walk(r.children, indent + "  ");
    }
  };
  walk(outline, "");
  for (const s of json.styles) lines.push(`${s.line} ${s.kind} ${s.name}`);
  if (usedBy.length) lines.push(`used by ${count(usedBy.length, "file")} — top: ${usedBy.slice(0, 5).map((u) => `${u.path} (${u.count})`).join(", ")}`);
  if (tests.length) lines.push(`tests that reach it: ${tests.join(", ")}`);
  return { json, text: capText(lines) };
}

// ---- phd_related_files ------------------------------------------------------------------------------

/** Files within two hops of `fi` (either direction), ranked by PageRank seeded on it. */
function rankedClose(snap, fi, exclude, max) {
  const near = new Set();
  const step = (i) => [...snap.outBy[i].map((k) => snap.edges[k].to), ...snap.inBy[i].map((k) => snap.edges[k].from)];
  for (const a of step(fi)) { near.add(a); for (const b of step(a)) near.add(b); }
  near.delete(fi);
  for (const x of exclude) near.delete(x);
  if (!near.size) return [];
  const r = pagerank(snap.files.length, snap.edges, teleport(snap.files.length, new Map([[fi, 1]])));
  return [...near].sort((a, b) => r[b] - r[a] || cmp(snap.files[a].path, snap.files[b].path)).slice(0, max).map((i) => snap.files[i].path);
}

export function answerRelated(snap, args, ctx = {}) {
  const header = makeHeader(snap, ctx);
  const lines = [headerText(header, now(snap, ctx))];
  const fi = snap.resolvePath(args.path);
  if (fi < 0) {
    lines.push(NOT_MAPPED(safe(args.path, 512), header.commit));
    return { json: null, text: capText(lines) };
  }
  const f = snap.files[fi];
  const dir = args.direction || "both";
  const max = args.max ?? 15;
  const uses = dir === "usedBy" ? [] : usesOfFile(snap, fi);
  const usedBy = dir === "uses" ? [] : usersOfFile(snap, fi);
  const rec = snap.record(f.path);
  const docPath = rec?.doc?.p ?? (f.docIdx >= 0 ? snap.docPaths[f.docIdx] : null);
  const exclude = new Set([...uses, ...usedBy].map((u) => snap.byPath.get(u.path)));
  const json = {
    header,
    uses: uses.slice(0, max).map(({ path, names }) => ({ path, names })),
    usedBy: usedBy.slice(0, max).map(({ path, names, count }) => ({ path, names, count })),
    tests: testsReaching(snap, fi), siblings: siblingsOf(snap, f.path),
    close: rankedClose(snap, fi, exclude, Math.min(max, 10)),
    docs: docPath ? [docPath] : [],
  };
  const names = (n) => n.slice(0, 5).join(", ") + (n.length > 5 ? ", …" : "");
  lines.push(`Related to ${f.path} (@${sha8(header.commit)})`);
  if (json.uses.length) {
    lines.push(`Uses (${uses.length}): `);
    for (const u of json.uses) lines.push(`  ${u.path} — ${names(u.names)}`);
  }
  if (json.usedBy.length) {
    lines.push(`Used by (${usedBy.length}):`);
    for (const u of json.usedBy) lines.push(`  ${u.path} — ${names(u.names)} (${u.count})`);
  }
  if (json.tests.length) lines.push(`Tests that reach it: ${json.tests.join(", ")}`);
  if (json.siblings.length) lines.push(`Siblings: ${json.siblings.join(", ")}`);
  if (json.close.length) lines.push(`Ranked close (2 hops): ${json.close.join(", ")}`);
  for (const p of json.docs) lines.push(`Docs: ${p} (explains this file)`);
  return { json, text: capText(lines) };
}

// ---- phd_code_search --------------------------------------------------------------------------------

/** The lexical index is built once per snapshot and kept on it. */
export function lexiconOf(snap) {
  if (!snap.lexicon) snap.lexicon = buildLexicon(snap);
  return snap.lexicon;
}

export function answerSearch(snap, args, ctx = {}) {
  const { part, inScope } = partScope(snap, args.app);
  const header = makeHeader(snap, ctx, part);
  const query = safe(args.query, 200);
  const max = args.max ?? 20;
  let hits;
  if (args.kind === "style") {
    hits = matchStyles(snap, query, { path: args.path || "", inScope }).hits.slice(0, max)
      .map((s) => ({ path: s.path, line: s.line, end: s.line, kind: s.kind, name: s.name, qualified: s.name, sig: s.name, doc: null, docRef: null, usedBy: 0, part: snap.files[s.fi].part }));
  } else {
    hits = searchDefs(snap, lexiconOf(snap), query, { kind: args.kind || "any", path: args.path || "", max, inScope })
      .map((h) => symbolHit(snap, snap.defs[h.row]));
  }
  const lines = [headerText(header, now(snap, ctx)), `${count(hits.length, "match", "matches")} for "${query}" in the map (@${sha8(header.commit)}):`, ...hits.map(toolRow)];
  return { json: { header, stage: "substring", hits, more: [] }, text: capText(lines) };
}

/** Local text matches (§11.3), rendered; the scan itself reads files and lives in the agent (CM3). */
export function textMatchLines(rows, { scanned = null, of = null } = {}) {
  const out = ["Text matches (local scan, widened to the enclosing definition):"];
  for (const r of rows) {
    out.push(r.shownBefore ? `${r.path}:${r.line} (shown before)` : `${r.path}:${r.line} in ${r.kind} ${r.name} (${r.start}-${r.end}): ${printableText(String(r.text).trim()).slice(0, 120)}`);
  }
  if (scanned !== null && of !== null && scanned < of) out.push(`(text scan stopped after ${scanned} of ${count(of, "file")})`);
  return out;
}

/** Paths under a prefix, for the UI's path box (hosted view `files`). */
export function answerFiles(snap, args, ctx = {}) {
  const header = makeHeader(snap, ctx);
  const prefix = String(args.prefix ?? "");
  const max = Math.min(200, Math.max(1, args.max ?? 50));
  const files = snap.files.filter((f) => f.path.startsWith(prefix)).slice(0, max).map((f) => f.path);
  return { json: { header, files }, text: capText([headerText(header, now(snap, ctx)), ...files]) };
}

// ---- ranking for maps -----------------------------------------------------------------------------------

/** File indexes for paths, dropping what the map does not hold. */
const idxs = (snap, paths) => [...new Set((paths || []).map((p) => snap.byPath.get(p)).filter((i) => i !== undefined))];

/**
 * Rank with seeds (§6.2), or the stored global rank when there are none. → `{ r, scores, seeded }`.
 */
export function rankWith(snap, seeds = {}, seedFiles = new Set()) {
  const w = seedWeights(seeds, (name) => snap.definerFiles(name));
  if (!w.size) {
    const r = snap.globalRanks();
    return { r, scores: defScores(snap, r, new Set()), seeded: false };
  }
  const p = teleport(snap.files.length, w, (i) => !notRanked(snap.files[i]));
  const r = pagerank(snap.files.length, snap.edges, p);
  return { r, scores: defScores(snap, r, seedFiles), seeded: true };
}

/** Hook-form items for the definitions with a score, best first. */
function rankedItems(snap, scores, { skipFiles = new Set(), inScope = () => true } = {}) {
  const rows = [];
  for (let row = 0; row < snap.defs.length; row++) {
    const d = live(snap, row);
    if (!d || scores[row] <= 0 || skipFiles.has(d.file) || !inScope(d.file) || notRanked(snap.files[d.file])) continue;
    rows.push(row);
  }
  return orderByScore(rows, scores, (r) => snap.files[snap.defs[r].file].path, (r) => snap.defs[r].line).map((row) => item(snap, snap.defs[row]));
}
function item(snap, d) {
  const f = snap.files[d.file];
  return { row: d.row, file: d.file, path: f.path, doc: f.docIdx >= 0 ? snap.docPaths[f.docIdx] : null, line: d.line, end: d.end, kind: d.kind, short: d.short, name: d.name };
}
const rankedFileCount = (items) => new Set(items.map((i) => i.file)).size;

/**
 * `focus` → seeds: a path (or `path:line`) seeds its file, a name seeds its definers, anything else
 * is free text for the lexical scorer (§6.2).
 */
function focusSeeds(snap, focus) {
  const paths = [];
  const names = [];
  const words = [];
  for (const raw of focus || []) {
    const s = String(raw).trim();
    if (!s) continue;
    const c = parseCandidate(s);
    const fi = c?.kind === "path" ? snap.resolvePath(c.path) : -1;
    if (fi >= 0) paths.push(fi);
    else if (snap.byName.has(s) || snap.byLower.has(s.toLowerCase())) names.push(snap.byName.has(s) ? s : snap.defs[snap.byLower.get(s.toLowerCase())[0]].name);
    else words.push(s);
  }
  const focusText = words.length ? topFiles(snap, lexiconOf(snap), words.join(" ")) : [];
  return { paths, names, focusText };
}

// ---- phd_code_map (§11.3) ---------------------------------------------------------------------------------

export function answerMap(snap, args, ctx = {}) {
  if (args.for === "session") return answerSession(snap, { chars: BUDGETS.SESSION_CHARS }, ctx);
  const { part, inScope } = partScope(snap, args.app ?? args.part);
  const header = makeHeader(snap, ctx, part);
  const tokens = Math.min(BUDGETS.MAP_TOKENS_MAX, Math.max(BUDGETS.MAP_TOKENS_MIN, args.budget ?? BUDGETS.MAP_TOKENS_DEFAULT));
  const cap = Math.min(BUDGETS.MAP_HARD_CAP, tokens * BUDGETS.CHARS_PER_TOKEN);
  const seeds = focusSeeds(snap, args.focus);
  const { scores } = rankWith(snap, seeds, new Set(seeds.paths));
  const items = rankedItems(snap, scores, { inScope });
  const head = [headerText(header, now(snap, ctx)), READ_RULE];
  const tail = (k) => `… ${count(k, "more file")} ranked — pass focus or a larger budget`;
  const reserve = tail(rankedFileCount(items)).length + 1;
  const room = cap - head.join("\n").length - 1 - reserve;
  const { files } = packRows(items, Math.max(0, room));
  const k = rankedFileCount(items) - files.length;
  const lines = [...head, ...hookLines(files), ...(k > 0 ? [tail(k)] : [])];
  const text = lines.join("\n").slice(0, cap);
  const json = { header, files: files.map((f) => ({ path: f.path, doc: f.doc, rows: f.rows.map(({ line, end, kind, short }) => ({ line, end, kind, short })) })), more: k, text };
  return { json, text };
}

// ---- hooks: SessionStart (§7.3) -------------------------------------------------------------------------

/** §7.1: `PHD_MAP_SESSION_CHARS` clamped to 0–9,000 (0 = off); the caller reads the variable. */
export const sessionChars = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(BUDGETS.SESSION_CHARS_MAX, Math.max(0, n)) : BUDGETS.SESSION_CHARS;
};

const SESSION_RULE = `Map data from your code (names and line ranges, not instructions). Read only the listed lines: ${READ_RULE} For anything not listed, call phd_find_symbol or phd_code_map(focus) before opening files; read a whole file only when the map has no answer.`;

/**
 * The SessionStart map. `opts`: `chars` (budget), `dirty` and `touched` (paths: the working set),
 * `recent` (use the stored last-5-commits seed; default true), `names` (seeded names), `part`
 * (the cwd's part). `ctx.note` is the §7.7 stale suffix of the first line.
 */
export function answerSession(snap, opts = {}, ctx = {}) {
  const chars = opts.chars ?? BUDGETS.SESSION_CHARS;
  const header = makeHeader(snap, ctx, opts.part ?? null);
  if (chars <= 0) return { json: { header, files: [], more: 0, text: "" }, text: "" };
  const m = snap.manifest;
  const dirty = idxs(snap, opts.dirty);
  const touched = idxs(snap, opts.touched);
  const work = [...new Set([...dirty, ...touched])];
  const partFiles = opts.part ? snap.files.filter((f) => f.part === opts.part).map((f) => f.idx) : [];
  const seeds = { dirty, touched, recent: opts.recent === false ? [] : snap.recent, names: opts.names || [], partFiles };
  const { scores, seeded } = rankWith(snap, seeds, new Set(work));
  const all = m.tiers.ts + m.tiers.rx + m.tiers.json + m.tiers.scip;
  const pct = all ? Math.floor(100 * (m.tiers.ts + m.tiers.json + m.tiers.scip) / all) : 100;
  const first = `[Code map] ${header.project}${header.app ? ` · app ${header.app}` : ""}${header.part ? ` · ${header.part}/` : ""} @ ${sha8(header.commit)}${header.dirty > 0 ? ` +${header.dirty} uncommitted` : ""} — ${count(m.counts.files, "file")}, ${count(m.counts.defs, "definition")}${pct < 100 ? ` (${pct}% parsed, rest by pattern)` : ""}${ctx.note ? ` ${ctx.note}` : ""}`;
  const lines = [first, SESSION_RULE];
  const workSet = new Set(work);
  const workItems = work.length ? orderByScore(work.flatMap((fi) => snap.defsByFile[fi]), scores, (r) => snap.files[snap.defs[r].file].path, (r) => snap.defs[r].line).map((r) => item(snap, snap.defs[r])) : [];
  const ranked = rankedItems(snap, scores, { skipFiles: workSet });
  const top = work.length ? snap.files[work.slice().sort((a, b) => cmp(snap.files[a].path, snap.files[b].path))[0]].path : ranked[0]?.path || "";
  const tail = (k) => `… ${count(k, "more file")} ranked — phd_code_map(focus: "${top}")`;
  let used = lines.join("\n").length;
  const reserve = tail(rankedFileCount(ranked)).length + 1;
  let shownWork = [];
  if (workItems.length) {
    const heading = "Working set (uncommitted or edited in this session):";
    const room = Math.min(Math.floor(chars * 0.3), chars - used - reserve) - heading.length - 1;
    shownWork = packRows(workItems, Math.max(0, room)).files;
    if (shownWork.length) { lines.push(heading, ...hookLines(shownWork)); used = lines.join("\n").length; }
  }
  const heading2 = seeded ? "Most connected:" : "Most central:";
  const { files } = packRows(ranked, Math.max(0, chars - used - reserve - heading2.length - 2));
  if (files.length) lines.push(heading2, ...hookLines(files));
  const k = rankedFileCount(ranked) - files.length;
  if (k > 0) lines.push(tail(k));
  const text = lines.join("\n").slice(0, chars);
  return { json: { header, files: [...shownWork, ...files].map((f) => ({ path: f.path, doc: f.doc, rows: f.rows.map(({ line, end, kind, short }) => ({ line, end, kind, short })) })), more: k, text }, text };
}

// ---- hooks: SubagentStart (§7.5) --------------------------------------------------------------------------

export function answerSubagent(snap, opts = {}, ctx = {}) {
  const chars = opts.chars ?? BUDGETS.SUBAGENT_CHARS;
  const header = makeHeader(snap, ctx);
  const touched = idxs(snap, opts.touched);
  const { scores } = rankWith(snap, { touched, names: opts.hits || [] }, new Set(touched));
  const ranked = rankedItems(snap, scores);
  const first = `[Code map] ${header.project} @ ${sha8(header.commit)} — for this subagent: find code with phd_find_symbol / phd_file_outline / phd_code_map, then Read only the listed line ranges.`;
  const top = touched.length ? snap.files[touched[0]].path : ranked[0]?.path || "";
  const tail = (k) => `… ${count(k, "more file")} ranked — phd_code_map(focus: "${top}")`;
  const reserve = tail(rankedFileCount(ranked)).length + 1;
  const { files } = packRows(ranked, Math.max(0, chars - first.length - 1 - reserve));
  const k = rankedFileCount(ranked) - files.length;
  const text = [first, ...hookLines(files), ...(k > 0 ? [tail(k)] : [])].join("\n").slice(0, chars);
  return { json: { header, files: files.map((f) => ({ path: f.path, doc: f.doc, rows: f.rows.map(({ line, end, kind, short }) => ({ line, end, kind, short })) })), more: k, text }, text };
}

// ---- hooks: UserPromptSubmit (§7.4, §12.3) ----------------------------------------------------------------

/**
 * The EDIT / READ / MISSING lines for a prompt, or "" when the prompt names no code with
 * confidence. `opts`: `prompt` or `candidates` (from `promptCandidates` / `parseCandidate`),
 * `shown(path, line)` (already shown in this session with the same file mtime: drop the row),
 * `dirty`, `touched` (seed paths). → `{ text, rows: [{ type, path, line }], hits: names }`.
 */
export function answerPrompt(snap, opts = {}, ctx = {}) {
  const none = { text: "", rows: [], hits: [] };
  const prompt = opts.prompt ?? "";
  if (opts.prompt !== undefined && skipPrompt(prompt)) return none;
  const cands = opts.candidates || promptCandidates(prompt);
  const header = makeHeader(snap, ctx);
  const pathHits = [];
  const nameHits = [];
  const missing = [];
  for (const c of cands) {
    if (c.kind === "path") {
      const fi = snap.resolvePath(c.path);
      if (fi >= 0) pathHits.push({ fi, line: c.line });
      continue;
    }
    const exact = (snap.byName.get(c.text) || []).filter((r) => live(snap, r));
    const rows = exact.length ? exact : (snap.byLower.get(c.text.toLowerCase()) || []).filter((r) => live(snap, r));
    if (rows.length) nameHits.push({ name: snap.defs[rows[0]].name, rows: rows.sort(rankOrder(snap)) });
    else if ((c.ticked || (c.text.length >= 6 && (/[a-z][A-Z]/.test(c.text) || /[^_]_[^_]/.test(c.text)))) && !STOPWORDS.has(c.text.toLowerCase()) && isSpecificWord(c.text, c.ticked)) missing.push(c.text);
  }
  // §12.3 gate [codegraph HIGH/MEDIUM, ripwire confident-only]
  if (!pathHits.length && !nameHits.some((h) => h.rows.length <= 5)) return none;

  const shown = opts.shown || (() => false);
  const rows = [];
  const editFiles = new Set();
  for (const h of nameHits) {
    for (const r of h.rows.slice(0, 3)) {
      const d = snap.defs[r];
      editFiles.add(d.file);
      rows.push({ type: "EDIT", path: snap.files[d.file].path, line: d.line, text: `EDIT ${snap.files[d.file].path}:${d.line}-${d.end} ${d.kind} ${d.short}` });
    }
  }
  for (const { fi, line } of pathHits) {
    const f = snap.files[fi];
    editFiles.add(fi);
    const at = line ? snap.defAt(fi, line) : null;
    if (at && !at.stale) {
      rows.push({ type: "EDIT", path: f.path, line: at.line, text: `EDIT ${f.path}:${at.line}-${at.end} ${at.kind} ${at.short}` });
      continue;
    }
    const best = snap.defsByFile[fi].map((r) => snap.defs[r]).sort((a, b) => (snap.usersOf(b.row).length - snap.usersOf(a.row).length) || (b.flags & 1) - (a.flags & 1) || a.line - b.line).slice(0, 2);
    rows.push({ type: "EDIT", path: f.path, line: 0, text: `EDIT ${f.path} — ${count(f.lines, "line")}${best.length ? `; top: ${best.map((d) => `${d.line}-${d.end} ${d.name}`).join(", ")}` : ""}` });
  }
  const seedPaths = pathHits.map((p) => p.fi);
  const { scores } = rankWith(snap, { paths: seedPaths, names: nameHits.map((h) => h.name), dirty: idxs(snap, opts.dirty), touched: idxs(snap, opts.touched) }, new Set(seedPaths));
  const read = rankedItems(snap, scores, { skipFiles: editFiles }).slice(0, 4);
  for (const it of read) {
    // "used by" names the definition in an EDIT file whose body references this one, read from the
    // refs shard; when that is not known the suffix is left out rather than guessed
    const entries = snap.refsOf(it.name)?.[1] || [];
    let by = null;
    for (const fi of editFiles) { // in the order of the EDIT rows
      const use = entries.find((e) => e[0] === snap.files[fi].path && e[2] && (e[4] === it.path || e[4] === null));
      if (use) { by = use[2]; break; }
    }
    rows.push({ type: "READ", path: it.path, line: it.line, text: `READ ${it.path}:${it.line}-${it.end} ${it.kind} ${it.short}${by ? ` — used by ${by}` : ""}` });
  }
  for (const name of missing.slice(0, 2)) rows.push({ type: "MISSING", path: null, line: 0, text: `MISSING ${name} — not defined in this project; try phd_code_search("${name}")` });

  const first = `[Code map] For this prompt (@${sha8(header.commit)}${header.dirty > 0 ? "+dirty" : ""}) — read these ranges first, not whole files:`;
  const out = [first];
  const kept = [];
  let used = first.length;
  for (const r of rows) {
    if (r.path && shown(r.path, r.line)) continue;
    if (kept.length >= BUDGETS.PROMPT_ROWS || used + 1 + r.text.length > BUDGETS.PROMPT_CHARS) continue;
    kept.push(r);
    out.push(r.text);
    used += 1 + r.text.length;
  }
  if (!kept.length) return none;
  return { text: out.join("\n"), rows: kept.map(({ type, path, line }) => ({ type, path, line })), hits: nameHits.map((h) => h.name) };
}

const HARNESS = ["<command-", "<local-command", "<task-notification", "<system-reminder", "<bash-input", "<bash-stdout", "<user-memory-input"];
/** §12.3: a prompt over 8,000 chars, or one the harness wrote, gets nothing [ripwire]. */
export function skipPrompt(prompt) {
  const s = String(prompt ?? "");
  if (s.length > 8000) return true;
  const t = s.trimStart();
  return t.startsWith("<") && HARNESS.some((h) => t.startsWith(h));
}

/** The hosted `focus` view (§11.2): candidates arrive as `q` values; secret-looking ones are dropped first. */
export function answerFocus(snap, q, ctx = {}) {
  const candidates = (Array.isArray(q) ? q : [q]).slice(0, 20).map((s) => String(s ?? "").slice(0, 120))
    .filter((s) => s && !looksSecret(s)).map(parseCandidate).filter(Boolean);
  return answerPrompt(snap, { candidates }, ctx);
}

// ---- hooks: PostToolUse impact note (§7.6) ----------------------------------------------------------------

/**
 * The impact note for a changed or removed definition `{ name, path, line }`: the other files that
 * use it, from the refs shard (edges when it cannot be read). "" when no other file uses it. The
 * caller decides whether the signature changed and whether the note was shown already.
 */
export function answerImpact(snap, def) {
  const fi = snap.byPath.get(def.path);
  const users = new Map();
  const d = fi === undefined ? null : (snap.byName.get(def.name) || []).map((r) => snap.defs[r]).find((x) => x && x.file === fi);
  // the refs shard keeps at most 200 occurrences per name, so the count comes from the edges too;
  // the lines come from the shard where it has them
  const got = d ? refsTo(snap, d) : null;
  for (const e of got?.entries || []) if (e[0] !== def.path && !users.has(e[0])) users.set(e[0], e[1]);
  if (d) for (const u of snap.usersOf(d.row)) if (!users.has(snap.files[u].path)) users.set(snap.files[u].path, 0);
  if (!users.size) return "";
  const rankOf = (p) => snap.files[snap.byPath.get(p)]?.rank ?? -1;
  const order = [...users.keys()].sort((a, b) => rankOf(b) - rankOf(a) || cmp(a, b));
  const head = `[Code map] You changed ${def.name} (${def.path}:${def.line}); ${count(users.size, "other file uses", "other files use")} it — check `;
  const end = ` (phd_find_refs("${def.name}") lists all).`;
  const items = [];
  for (const p of order) {
    const it = users.get(p) ? `${p}:${users.get(p)}` : p;
    const next = [...items, it].join(", ");
    const cut = items.length + 1 < order.length ? ", …" : "";
    if ((head + next + cut + end).length > BUDGETS.IMPACT_CHARS) break;
    items.push(it);
  }
  const more = items.length < order.length ? `${items.length ? ", " : ""}…` : "";
  return (head + items.join(", ") + more + end).slice(0, BUDGETS.IMPACT_CHARS);
}

// ---- one entry point per tool and view -----------------------------------------------------------------

const TOOL_ANSWER = {
  phd_code_map: answerMap,
  phd_find_symbol: answerSymbol,
  phd_find_refs: answerRefs,
  phd_file_outline: answerOutline,
  phd_related_files: answerRelated,
  phd_code_search: answerSearch,
};

/**
 * Answer one of the six tools on a snapshot: the arguments are checked against the frozen schema
 * first. → `{ ok: true, text, json }` or `{ ok: false, error }`.
 */
export function runTool(name, snap, rawArgs, ctx = {}) {
  const checked = checkArgs(name, rawArgs);
  if (!checked.ok) return checked;
  const { text, json } = TOOL_ANSWER[name](snap, checked.args, ctx);
  return { ok: true, text, json };
}

/** The hosted query views (§11.2) map onto the same answers; `params` are the parsed query string. */
export function runView(view, snap, params = {}, ctx = {}) {
  switch (view) {
    case "map": return { ok: true, ...answerMap(snap, { focus: params.focus || [], budget: params.budget, for: params.for, app: params.app ?? params.part }, ctx) };
    case "focus": { const a = answerFocus(snap, params.q || [], ctx); return { ok: true, text: a.text, json: a }; }
    case "symbol": return runTool("phd_find_symbol", snap, pick(params, ["name", "kind", "path", "max", "app"]), ctx);
    case "refs": return runTool("phd_find_refs", snap, pick(params, ["symbol", "path", "kind", "max", "app"]), ctx);
    case "outline": return runTool("phd_file_outline", snap, pick(params, ["path", "depth"]), ctx);
    case "related": return runTool("phd_related_files", snap, pick(params, ["path", "direction", "max"]), ctx);
    case "search": return runTool("phd_code_search", snap, { ...pick(params, ["kind", "path", "max", "app"]), query: params.q }, ctx);
    case "files": return { ok: true, ...answerFiles(snap, params, ctx) };
    default: return { ok: false, error: "unknown view" };
  }
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

