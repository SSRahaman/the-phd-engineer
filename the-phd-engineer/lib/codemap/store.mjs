/**
 * The local store of one scope's code map (§8.1): `<cacheDir>/codemap/<key>/`.
 *
 * | file | holds |
 * |---|---|
 * | `state.json` | the scope's own state (head, sig, per-file stamps, manifest, upload, guard, stats) |
 * | `records/<xx>.json` | FileRecords with their local `r`, bucketed by `sha256(rel)` (256 buckets) |
 * | `obj/<sha256>.json` | snapshot objects, canonical JSON; the last 2 manifests' objects are kept |
 * | `overlay/<sha256(rel)>.json` | hook-written fresher records `{rec, x, mtimeMs, size, b, at}` |
 * | `docs.json` | the doc table's cache: headings and backticked names per `.md`, by (mtime, size) |
 * | `lock`, `again` | the refresh lock (`lib/lock.mjs`) and the re-run flag |
 *
 * >>> RULE (invariant 1): the store lives in phd's cache folder, never in the project. The folder
 * is 0700 and every file 0600: records hold signatures and reference names of private code.
 * >>> RULE: every write is atomic (a temp file in the same folder, then rename), so a reader never
 * sees half a file and a crash leaves the previous file whole.
 * >>> RULE: hooks and the inline pass write `overlay/` only. `records/` and `state.json` belong to
 * the refresh holding `lock` (§8.2 "Overlay"; verifier note 13).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { cacheDir } from "../paths.mjs";
import { KEY_RE, encodeObject } from "./engine/index.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/** `sha256(projectId + "\0" + absolute scope root).slice(0, 24)`: the index cache's scheme (`lib/push.mjs`). */
export const storeKey = (projectId, root) => sha256(`${projectId}\0${root}`).slice(0, 24);
/** The bucket of a path: the first two hex characters of its SHA-256. */
export const bucketOf = (rel) => sha256(rel).slice(0, 2);
export const overlayName = (rel) => `${sha256(rel)}.json`;

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  try { renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
}
function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

export class Store {
  /**
   * @param {string} dir the scope's folder
   */
  constructor(dir) {
    this.dir = dir;
    this.recordsDir = path.join(dir, "records");
    this.objDir = path.join(dir, "obj");
    this.overlayDir = path.join(dir, "overlay");
    this.stateFile = path.join(dir, "state.json");
    this.docsFile = path.join(dir, "docs.json");
    this.lockFile = path.join(dir, "lock");
    this.againFile = path.join(dir, "again");
  }

  /** Create the folders, 0700 (and tighten them when they exist with looser modes). */
  ensure() {
    for (const d of [this.dir, this.recordsDir, this.objDir, this.overlayDir]) {
      mkdirSync(d, { recursive: true, mode: 0o700 });
      try { chmodSync(d, 0o700); } catch { /* not ours to change; the files are still 0600 */ }
    }
    return this;
  }

  // ---- state.json ------------------------------------------------------------------------------
  readState() {
    const s = readJson(this.stateFile);
    return s && s.v === 1 && typeof s.files === "object" && s.files ? s : null;
  }
  writeState(state) { writeAtomic(this.stateFile, JSON.stringify(state)); }

  // ---- records/ --------------------------------------------------------------------------------
  /** `{ rel: { rec, x } }` of one bucket. */
  readBucket(xx) {
    const b = readJson(path.join(this.recordsDir, `${xx}.json`));
    return b && b.v === 1 && b.files && typeof b.files === "object" ? new Map(Object.entries(b.files)) : new Map();
  }
  writeBucket(xx, map) {
    writeAtomic(path.join(this.recordsDir, `${xx}.json`), JSON.stringify({ v: 1, files: Object.fromEntries([...map].sort((a, b) => (a[0] < b[0] ? -1 : 1))) }));
  }
  /** Every stored entry, `rel → { rec, x }`. */
  readAllRecords() {
    const out = new Map();
    let names = [];
    try { names = readdirSync(this.recordsDir).filter((n) => /^[0-9a-f]{2}\.json$/.test(n)); } catch { /* none yet */ }
    for (const n of names) for (const [rel, e] of this.readBucket(n.slice(0, 2))) out.set(rel, e);
    return out;
  }
  /**
   * Replace the stored entries: only buckets whose content changed are rewritten (§8.1 "Only
   * touched buckets are rewritten").
   * @param {Map<string, object>} entries every entry that should exist
   * @param {Set<string>} touched the paths whose entry is new, changed or removed
   */
  writeRecords(entries, touched) {
    const buckets = new Set([...touched].map(bucketOf));
    for (const xx of buckets) {
      const m = new Map();
      for (const [rel, e] of entries) if (bucketOf(rel) === xx) m.set(rel, e);
      if (m.size) this.writeBucket(xx, m);
      else try { unlinkSync(path.join(this.recordsDir, `${xx}.json`)); } catch { /* none */ }
    }
  }

  // ---- obj/ ------------------------------------------------------------------------------------
  /**
   * Write one object under its canonical key. Objects are content-addressed, so one already on disk
   * under `knownKey` is not encoded or written again. → key
   */
  writeObject(obj, knownKey = null) {
    if (knownKey && KEY_RE.test(knownKey) && existsSync(path.join(this.objDir, `${knownKey}.json`))) return knownKey;
    const { text, key } = encodeObject(obj);
    const file = path.join(this.objDir, `${key}.json`);
    if (!existsSync(file)) writeAtomic(file, text);
    return key;
  }
  /** A stored object, or null (missing, unreadable, or not under a key-shaped name). */
  readObject(key) {
    return typeof key === "string" && KEY_RE.test(key) ? readJson(path.join(this.objDir, `${key}.json`)) : null;
  }
  /** Every object key a manifest lists (itself included). */
  keysOf(manifestKey) {
    const m = this.readObject(manifestKey);
    if (!m || m.kind !== "manifest") return [];
    return [manifestKey, m.graph, ...m.docs, ...m.defs, ...m.edges, ...m.files.keys, ...m.refs.keys];
  }
  /** Delete every object no kept manifest lists. → number deleted */
  pruneObjects(manifests) {
    const keep = new Set(manifests.filter(Boolean).flatMap((k) => this.keysOf(k)));
    let n = 0;
    let names = [];
    try { names = readdirSync(this.objDir); } catch { return 0; }
    for (const name of names) {
      const key = name.replace(/\.json$/, "");
      if (keep.has(key)) continue;
      // temp files of a crashed write go too
      try { unlinkSync(path.join(this.objDir, name)); n++; } catch { /* gone */ }
    }
    return n;
  }

  // ---- overlay/ --------------------------------------------------------------------------------
  readOverlay(rel) { return readJson(path.join(this.overlayDir, overlayName(rel))); }
  writeOverlay(rel, ov) {
    mkdirSync(this.overlayDir, { recursive: true, mode: 0o700 });
    writeAtomic(path.join(this.overlayDir, overlayName(rel)), JSON.stringify(ov));
  }
  deleteOverlay(rel) { try { unlinkSync(path.join(this.overlayDir, overlayName(rel))); } catch { /* none */ } }
  /** Every overlay `{ rec, x, mtimeMs, size, b, at }` with a record path (one `readdir`, §11.4). */
  listOverlays() {
    let names = [];
    try { names = readdirSync(this.overlayDir).filter((n) => /^[0-9a-f]{64}\.json$/.test(n)); } catch { return []; }
    // an overlay counts only under its own path's name, so a file cannot speak for another path
    return names.map((n) => [n, readJson(path.join(this.overlayDir, n))])
      .filter(([n, o]) => o && o.rec && typeof o.rec.p === "string" && overlayName(o.rec.p) === n)
      .map(([, o]) => o);
  }

  // ---- docs.json -------------------------------------------------------------------------------
  readDocsCache() { const d = readJson(this.docsFile); return d && d.v === 1 && d.docs ? d.docs : {}; }
  writeDocsCache(docs) { writeAtomic(this.docsFile, JSON.stringify({ v: 1, docs })); }
}

/**
 * The store of one scope: `<cacheDir>/codemap/<storeKey(projectId, root)>/`.
 * @param {{ env?: NodeJS.ProcessEnv, projectId?: string, root: string, dir?: string }} o
 *   `projectId` is "local" for an unlinked folder (§9.1); `dir` overrides the location (tests).
 */
export function openStore({ env = process.env, projectId = "local", root, dir }) {
  return new Store(dir || path.join(cacheDir(env), "codemap", storeKey(projectId, root)));
}
