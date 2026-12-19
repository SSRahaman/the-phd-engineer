/**
 * The refresh of one scope's code map (§8.2 steps 1–7), and the small API CM3 builds on.
 *
 *   refresh(scope, { reason, maxMs, upload, … })
 *    1. freshness: HEAD, branch, and the porcelain signature (in git, with `repoGuard` ok) or the
 *       file list's (rel, size, mtime) signature (outside git, or guard not ok: `status` never
 *       runs then). Same HEAD and signature → "fresh".
 *    2. the file list (§8.3).
 *    3. per file: keep when (mtime, size) match and the file is older than the last scan by 2 s
 *       (the racy-git rule); else hash it: same blob → keep; a hook overlay with that blob → take
 *       its record; else queue it. A listed path that is gone or not a regular file is deleted.
 *    4. vanished paths are deleted; paths skipped by the file cap are KEPT (skipped ≠ deleted).
 *    5. extraction (tier 1 when available — never, in this version — else regex; through the
 *       worker pool when asked).
 *    6. rebuild from all records: imports resolved, dotted paths pinned, docs and doc lines, parts,
 *       then the engine's `assembleSnapshot` (graph, defs, edges, files and refs shards, manifest).
 *    7. write records → objects → manifest → state.json LAST [CBM #937]; then drop overlays that are
 *       stale or folded in, and objects no kept manifest lists.
 *    8. `upload` (CM3's callback), after the baseline is committed; its failure is recorded, never
 *       thrown, and never undoes 1–7.
 *
 * >>> RULE (invariant 5): a failed or partial refresh never replaces the last good snapshot:
 * nothing that names the new snapshot is written before every object it lists is on disk.
 * >>> RULE: the refresh holds the scope lock (`lock`, `lib/lock.mjs`) unless the caller says it
 * already does (`locked: true`, CM3's background job). Busy → `{ status: "busy" }`; writing the
 * `again` flag is the caller's decision (`markAgain`).
 * >>> RULE (invariant 1): nothing is written into the project; everything goes to the store.
 */
import { lstatSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { tryLock } from "../lock.mjs";
import { scanRust, rustContext } from "../index/rust.mjs";
import { LIMITS, assembleSnapshot, loadSnapshot, withOverlay } from "./engine/index.mjs";
import { blobId, listFiles, readBytes } from "./files.mjs";
import { BACKGROUND_MS, branchOf, guardFor, headOf, recentFiles, scopeStatus, workTree } from "./git.mjs";
import { docFor, docLineFor, readDoc } from "./docs.mjs";
import { resolverFor } from "./resolve.mjs";
import { partOf } from "./scope.mjs";
import { openStore } from "./store.mjs";
import { grammarStatus, tier1For } from "./extract/treesitter.mjs";
import { extractFile } from "./worker.mjs";
import { createPool } from "./pool.mjs";
import { langOf } from "./langs.mjs";

const RACY_MS = 2000;
const INLINE_MAX = 50;
const MAX_CONTEXT_BYTES = 512 * 1024;
const sha1 = (s) => createHash("sha1").update(s).digest("hex");
const AGENT = "phd";

/**
 * @typedef {object} ScopeInput
 * @property {string} scope "repo" | "app.<name>"
 * @property {string} root absolute scope root
 * @property {string} [projectId] "local" when unlinked (§9.1)
 * @property {Array<{ key: string, path: string }>} [parts] clouddocs parts (§9.3)
 * @property {Array<{ scope: string, root: string, label: string }>} [coreApps] Frappe core apps
 *   whose definitions this scope's map borrows (§9.2)
 */

/** The signature of a file list outside git (§8.2 step 1): every listed (rel, size, mtime). */
const listSig = (listing) => sha1([...listing.files, ...listing.docs, ...listing.context].map((f) => `${f.rel}\0${f.size}\0${Math.trunc(f.mtimeMs)}`).sort().join("\n"));

/** The porcelain signature (§8.2 step 1): each entry folded with its path's (size, mtime). */
function statusSig(root, status) {
  const parts = status.entries.map((e) => {
    let s = "-";
    try { const st = lstatSync(path.join(root, ...e.path.split("/"))); s = `${st.size}\0${Math.trunc(st.mtimeMs)}`; } catch { /* deleted */ }
    return `${e.code}\0${e.path}\0${s}`;
  }).sort();
  return sha1(parts.join("\n"));
}

/** Read the small manifests the resolver and the framework rules need, bounded. */
function readContext(root, listing) {
  const out = new Map();
  for (const f of listing.context) {
    if (f.size > MAX_CONTEXT_BYTES) continue;
    const b = readBytes(f.abs, MAX_CONTEXT_BYTES);
    if (b) out.set(f.rel, b.toString("utf8"));
  }
  return out;
}

/**
 * What the framework rules need to know about the project: its JS dependencies (every
 * `package.json` in the scope) and its Frappe app (the folder holding `hooks.py` with an
 * `__init__.py` beside it).
 */
export function projectContext(context, files) {
  const deps = new Set();
  for (const [p, t] of context) {
    if (!p.endsWith("package.json")) continue;
    try {
      const j = JSON.parse(t);
      for (const k of ["dependencies", "devDependencies", "peerDependencies"]) for (const d of Object.keys(j?.[k] || {})) deps.add(d);
    } catch { /* not JSON: no dependencies from it */ }
  }
  let frappe = null;
  for (const f of files) {
    if (!/(^|\/)hooks\.py$/.test(f)) continue;
    const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "";
    if (dir && files.has(`${dir}/__init__.py`) && (!frappe || dir.length < frappe.dir.length)) frappe = { app: dir.split("/").pop(), dir };
  }
  return { deps: [...deps].sort(), frappe };
}

/** The scope's store, opened and created. */
export function storeFor(scope, env = process.env) {
  return openStore({ env, projectId: scope.projectId || "local", root: scope.root }).ensure();
}

/** Write the re-run flag (§8.4: a busy background run leaves it for the holder). */
export function markAgain(store) {
  try { writeFileSync(store.againFile, new Date().toISOString(), { mode: 0o600 }); } catch { /* best effort */ }
}

/**
 * Refresh a scope's map (§8.2 steps 1–7, then the `upload` callback for step 8).
 * @param {ScopeInput} scope
 * @param {object} [o]
 * @param {string} [o.reason] why ("manual", "start", "commit", "stop", "git-hook", "first"); "full" re-checks everything
 * @param {number} [o.maxMs] the inline form (§8.2 `maxMs`): step 1, then ≤ 50 changed files as overlays
 * @param {(ctx: { store: object, scope: ScopeInput, state: object, manifestKey: string }) => Promise<object|void>} [o.upload]
 *   step 8; may return `{ upload }` to record in state (CM3's `upload.mjs`)
 * @param {NodeJS.ProcessEnv} [o.env]
 * @param {object} [o.store] a store (tests); default `storeFor(scope, env)`
 * @param {boolean} [o.locked] the caller holds the scope lock already
 * @param {boolean} [o.useWorker] extract through the worker pool (default: only when tier 1 is available)
 * @param {object} [o.pool] options for `createPool` (tests)
 * @param {boolean} [o.defsOnly] definitions only (a Frappe core app, §9.2)
 * @param {(rel: string) => void} [o.onExtract] called for every file extracted (tests)
 * @param {() => void} [o.beforeState] called just before state.json is written (tests: a crash there)
 * @param {string} [o.grammarsDir] the grammars folder (tests)
 * @param {number} [o.maxFiles] the file cap (tests; default 30,000)
 * @param {number} [o.timeoutMs] git deadline (30 s in background refreshes)
 * @param {() => number} [o.now]
 * @returns {Promise<object>} `{ status: "fresh"|"built"|"inline"|"busy"|"failed", … }`
 */
export async function refresh(scope, o = {}) {
  const env = o.env || process.env;
  const store = o.store || storeFor(scope, env);
  store.ensure();
  const now = o.now || Date.now;
  const timeoutMs = o.timeoutMs ?? BACKGROUND_MS;
  const inline = typeof o.maxMs === "number";
  const lock = o.locked || inline ? null : tryLock(store.lockFile, { staleMs: 10 * 60_000 });
  if (!o.locked && !inline && !lock) return { status: "busy", store };
  try {
    return await run(scope, o, { env, store, now, timeoutMs, inline, lock });
  } catch (e) {
    // a failed refresh keeps the last good baseline; the error is recorded for `phd map status`
    try { const s = store.readState(); if (s) store.writeState({ ...s, lastError: String(e?.message || e).slice(0, 300) }); } catch { /* nothing more to do */ }
    return { status: "failed", error: String(e?.message || e), store };
  } finally {
    lock?.release();
  }
}

async function run(scope, o, { env, store, now, timeoutMs, inline, lock }) {
  const t0 = now();
  const root = scope.root;
  const prev = store.readState();
  const tree = await workTree(root, timeoutMs);
  const head = tree ? await headOf(root, timeoutMs) : null;
  const branch = tree ? await branchOf(root, timeoutMs) : "(detached)";
  const guard = tree ? await guardFor(root, prev?.guard, timeoutMs) : null;
  const status = tree ? await scopeStatus(root, tree, guard, timeoutMs) : null;
  const scanStart = now();
  let listing = null;
  let sig;
  if (status) sig = statusSig(root, status);
  else { listing = await listFiles(root, { git: !!tree, timeoutMs, maxFiles: o.maxFiles }); sig = listSig(listing); }
  const haveBaseline = !!(prev && prev.manifest && store.readObject(prev.manifest));
  if (haveBaseline && prev.head === head && prev.sig === sig && o.reason !== "full") return { status: "fresh", store, manifestKey: prev.manifest, head, sig };

  if (inline) return inlinePass(scope, { store, prev, status, root, env });

  // ---- 2. the file list
  if (!listing) listing = await listFiles(root, { git: !!tree, timeoutMs, maxFiles: o.maxFiles });
  lock?.touch();
  const tiers = grammarStatus(o.grammarsDir ? { dir: o.grammarsDir } : {});
  const entries = store.readAllRecords();
  const oldFiles = prev?.files || {};
  const context = readContext(root, listing);
  const fileSet = new Set(listing.files.map((f) => f.rel));
  const project = projectContext(context, fileSet);

  // ---- 3. keep, take an overlay, or queue
  const nextFiles = {};
  const queue = [];
  const touched = new Set();
  let kept = 0, fromOverlay = 0;
  const lastScan = prev?.scanStart ?? 0;
  for (const f of listing.files) {
    const p = oldFiles[f.rel];
    const e = entries.get(f.rel);
    if (p && e && p[0] === f.mtimeMs && p[1] === f.size && f.mtimeMs < lastScan - RACY_MS && e.rec?.b === p[2] && e.rec.l === f.lang) {
      nextFiles[f.rel] = p; kept++; continue;
    }
    const bytes = f.size <= 64 * 1024 * 1024 ? readBytes(f.abs, 64 * 1024 * 1024) : null;
    const blob = bytes ? blobId(bytes) : null;
    if (blob && e && e.rec?.b === blob && e.rec.l === f.lang && !(e.rec.t === "inline" && tier1For(f.lang, tiers))) {
      nextFiles[f.rel] = [f.mtimeMs, f.size, blob, e.rec.t]; kept++; continue;
    }
    const ov = blob ? store.readOverlay(f.rel) : null;
    if (ov && ov.b === blob && ov.rec && ov.rec.p === f.rel && ov.x && ov.rec.l === f.lang) {
      const t = tier1For(f.lang, tiers) ? "inline" : "rx";
      entries.set(f.rel, { rec: { ...ov.rec, t }, x: ov.x });
      nextFiles[f.rel] = [f.mtimeMs, f.size, blob, t];
      touched.add(f.rel); fromOverlay++; continue;
    }
    queue.push(f);
  }

  // ---- 4. vanished: deleted unless skipped by the cap
  const over = new Set(listing.over);
  let deleted = 0;
  for (const rel of new Set([...entries.keys(), ...Object.keys(oldFiles)])) {
    if (fileSet.has(rel) || nextFiles[rel]) continue;
    if (over.has(rel) && entries.has(rel)) { nextFiles[rel] = oldFiles[rel] || [0, 0, entries.get(rel).rec.b, entries.get(rel).rec.t]; continue; }
    if (entries.delete(rel)) deleted++;
    touched.add(rel);
  }

  // ---- 5. extraction
  const pool = o.useWorker || queue.some((f) => tier1For(f.lang, tiers)) ? createPool({ env, ...(o.pool || {}) }) : null;
  const extracted = [];
  let workerFailures = 0;
  try {
    for (const f of queue) {
      lock?.touch();
      const job = { rel: f.rel, abs: f.abs, lang: f.lang, project, defsOnly: !!o.defsOnly };
      let res = pool ? await pool.run(job) : extractFile(job);
      if (pool && !res.ok && res.error !== "gone" && res.error !== "not a regular file") { workerFailures++; res = extractFile(job); }
      o.onExtract?.(f.rel);
      if (!res.ok) { if (entries.delete(f.rel)) deleted++; touched.add(f.rel); continue; }
      entries.set(f.rel, { rec: res.rec, x: res.x });
      nextFiles[f.rel] = [res.mtimeMs, res.size, res.blob, res.rec.t];
      touched.add(f.rel);
      extracted.push(f.rel);
    }
  } finally { pool?.close(); }

  // ---- 6. rebuild from all records
  const docCache = store.readDocsCache();
  const docs = new Map();
  const nextDocCache = {};
  for (const d of listing.docs) {
    const c = docCache[d.rel];
    let doc = c && c.m === d.mtimeMs && c.s === d.size ? c : null;
    if (!doc) { const b = readBytes(d.abs, LIMITS.MAX_PARSE_SIZE); if (!b) continue; doc = { m: d.mtimeMs, s: d.size, ...readDoc(b.toString("utf8")) }; }
    nextDocCache[d.rel] = doc;
    docs.set(d.rel, doc);
  }
  const rust = rustCtx(root, listing);
  const resolver = resolverFor({ files: fileSet, entries, context }, { rust });
  const stats = { skipped: listing.skipped, dropped: listing.dropped, trimmed: 0 };
  const records = [];
  for (const f of listing.files) {
    const e = entries.get(f.rel);
    if (!e) continue;
    records.push(finish(f.rel, e, { resolver, docs, parts: scope.parts, stats, defsOnly: !!o.defsOnly }));
  }
  const core = coreRecords(scope, env, new Set(records.map((r) => r.p)));
  const recent = head && !o.defsOnly ? (await recentFiles(root, 5, timeoutMs)).filter(([p]) => fileSet.has(p)) : [];
  const builtAt = new Date(now()).toISOString();
  const { manifestKey, manifest, objects } = assembleSnapshot({
    scope: scope.scope, commit: head, branch, builtAt, agent: AGENT,
    records: [...records, ...core.records], dirtyPaths: status ? status.entries.map((x) => x.path) : [],
    docs: [...docs].map(([p, d]) => ({ p, headings: d.h })), recent, coreFiles: core.paths, stats,
  });

  // ---- 7. records → objects → manifest → state.json LAST
  store.writeRecords(entries, touched);
  for (const [key, obj] of objects) if (obj.kind !== "manifest") store.writeObject(obj, key);
  store.writeObject(manifest, manifestKey);
  store.writeDocsCache(nextDocCache);
  const state = {
    v: 1, scope: scope.scope, root, head, branch, sig, scanStart, builtAt,
    manifest: manifestKey, prevManifest: prev?.manifest && prev.manifest !== manifestKey ? prev.manifest : prev?.prevManifest ?? null,
    files: nextFiles, recent, context: [...context.keys()], project,
    upload: prev?.upload ?? null, guard: guard ? { args: guard.args, ok: guard.ok, unread: guard.unread, cfgMtimes: guard.cfgMtimes } : null,
    stats: { ...manifest.counts, ...stats, extracted: extracted.length, kept, fromOverlay, deleted, workerFailures, ms: now() - t0 },
    extractor: { tier1: tiers.available, reason: tiers.reason, used: "rx" },
    lastError: null,
  };
  o.beforeState?.();
  store.writeState(state);
  dropOverlays(store, root, entries);
  store.pruneObjects([state.manifest, state.prevManifest]);

  // ---- 8. upload (CM3)
  let uploadError = null;
  if (o.upload) {
    try {
      const r = await o.upload({ store, scope, state, manifestKey });
      if (r && r.upload) store.writeState({ ...state, upload: r.upload });
    } catch (e) {
      uploadError = String(e?.message || e).slice(0, 300);
      store.writeState({ ...state, lastError: uploadError });
    }
  }
  return { status: "built", store, manifestKey, manifest, state, extracted, kept, deleted, uploadError };
}

/** The record as stored and hashed: imports resolved, dotted paths pinned, doc, doc lines, part. */
function finish(rel, entry, { resolver, docs, parts, stats, defsOnly }) {
  const rec = { ...entry.rec, d: entry.rec.d.map((d) => [...d]), r: { ...(entry.rec.r || {}) } };
  if (!defsOnly) {
    const { imp, ext, dropped } = resolver.resolveImports(rel, entry);
    rec.imp = imp;
    rec.ext = ext;
    stats.dropped += dropped;
    for (const [dotted, line] of entry.x?.dotted || []) {
      const t = resolver.resolveDotted(dotted);
      const old = rec.r[t.name];
      const count = (old ? old[0] : 0) + 1;
      const lines = [...new Set([...(old ? old[1] : []), line])].sort((a, b) => a - b).slice(0, LIMITS.MAX_REF_LINES_PER_NAME);
      const to = t.to ? [...new Set([...(old && Array.isArray(old[4]) ? old[4] : []), ...t.to])] : null;
      rec.r[t.name] = to ? [count, lines, t.member ? 1 : 0, "string", to] : [count, lines, t.member ? 1 : 0, "string"];
    }
  } else { rec.imp = []; rec.ext = []; rec.r = {}; }
  rec.pt = partOf(parts, rel);
  const doc = docFor(rel, docs);
  rec.doc = doc;
  const d = doc ? docs.get(doc.p) : null;
  for (const row of rec.d) row[8] = d ? docLineFor(row[0], d) : 0;
  return rec;
}

/** Records of the Frappe core apps this scope borrows (§9.2): definitions only, never ranked. */
function coreRecords(scope, env, own) {
  const records = [];
  const paths = new Set();
  for (const c of Array.isArray(scope.coreApps) ? scope.coreApps : []) {
    const store = openStore({ env, projectId: scope.projectId || "local", root: c.root });
    const state = store.readState();
    if (!state) continue;
    for (const [rel, e] of store.readAllRecords()) {
      if (!state.files[rel] || own.has(rel) || paths.has(rel)) continue;   // the scope's own file wins a clash of paths
      records.push({ ...e.rec, pt: c.label.slice(0, 40), r: {}, imp: [], ext: [] });
      paths.add(rel);
    }
  }
  return { records, paths };
}

function rustCtx(root, listing) {
  const cargo = listing.context.filter((f) => f.rel.endsWith("Cargo.toml")).map((f) => f.rel);
  if (!cargo.length) return null;
  try { return rustContext(scanRust(root, cargo)?.crates); } catch { return null; }
}

/** Overlays whose stamp no longer matches the file, or whose record the refresh folded in, go. */
function dropOverlays(store, root, entries) {
  for (const ov of store.listOverlays()) {
    const rel = ov.rec.p;
    let st = null;
    try { st = lstatSync(path.join(root, ...rel.split("/"))); } catch { /* gone */ }
    const stale = !st || !st.isFile() || st.mtimeMs !== ov.mtimeMs || st.size !== ov.size;
    if (stale || entries.get(rel)?.rec.b === ov.b) store.deleteOverlay(rel);
  }
}

// ---- the inline pass and overlays (§8.2 maxMs, §12.3 PostToolUse) ------------------------------------

/**
 * Re-extract one file with the regex tier and write it as an overlay (never `records/` or
 * `state.json`, which belong to the locked refresh). → the overlay, or null when the file is not
 * mapped, gone, or not a regular file.
 * @param {{ store: object, root: string, rel: string }} o
 */
export function extractInline({ store, root, rel }) {
  const lang = langOf(rel);
  if (!lang || lang === "doc") return null;
  const state = store.readState();
  const abs = path.join(root, ...rel.split("/"));
  const res = extractFile({ rel, abs, lang, project: state?.project || {} });
  if (!res.ok) return null;
  const files = new Set([...Object.keys(state?.files || {}), rel]);
  const context = new Map();
  for (const c of state?.context || []) { const b = readBytes(path.join(root, ...c.split("/")), MAX_CONTEXT_BYTES); if (b) context.set(c, b.toString("utf8")); }
  const resolver = resolverFor({ files, entries: new Map([[rel, { rec: res.rec, x: res.x }]]), context });
  const { imp, ext } = resolver.resolveImports(rel, { rec: res.rec, x: res.x });
  const rec = { ...res.rec, t: "inline", imp, ext };
  const ov = { rec, x: res.x, mtimeMs: res.mtimeMs, size: res.size, b: res.blob, at: new Date().toISOString() };
  store.writeOverlay(rel, ov);
  return ov;
}

/** The inline refresh: ≤ 50 changed files become overlays; the rest is left to a background run. */
function inlinePass(scope, { store, prev, status, root }) {
  const changed = (status ? status.entries.map((e) => e.path) : []).filter((rel) => {
    const p = prev?.files?.[rel];
    try { const st = lstatSync(path.join(root, ...rel.split("/"))); return !p || p[0] !== st.mtimeMs || p[1] !== st.size; } catch { return false; }
  });
  let done = 0;
  for (const rel of changed.slice(0, INLINE_MAX)) if (extractInline({ store, root, rel })) done++;
  return { status: "inline", store, inline: done, rest: Math.max(0, changed.length - INLINE_MAX), background: changed.length > INLINE_MAX || !status };
}

/**
 * The local snapshot with every applicable overlay (§8.2, §11.4): what hooks and the local MCP
 * answer from. → `{ snapshot, state }`, or null when there is no snapshot yet.
 * @param {{ store: object, root: string }} o
 */
export function loadLocal({ store, root }) {
  const state = store.readState();
  if (!state?.manifest) return null;
  const snap = loadSnapshot({ manifest: state.manifest, get: (k) => store.readObject(k) });
  const overlays = store.listOverlays().map((ov) => {
    let current = null;
    try { const st = lstatSync(path.join(root, ...ov.rec.p.split("/"))); if (st.isFile()) current = { mtimeMs: st.mtimeMs, size: st.size }; } catch { /* gone */ }
    return { rec: ov.rec, mtimeMs: ov.mtimeMs, size: ov.size, b: ov.b, current };
  });
  return { snapshot: withOverlay(snap, overlays), state };
}

/** Build every scope `scopesFor` gave, core apps first (definitions only), then the user's apps. */
export async function refreshAll({ scopes, core = [] }, o = {}) {
  const out = [];
  for (const c of core) out.push(await refresh({ ...c, projectId: o.projectId }, { ...o, defsOnly: true, upload: undefined }));
  for (const s of scopes) out.push(await refresh({ ...s, projectId: o.projectId, coreApps: core, parts: o.parts }, o));
  return out;
}
