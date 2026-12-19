/**
 * One file's extraction (`extractFile`), and the worker process that runs it for the pool.
 *
 * Run as a child (`pool.mjs` forks this file): it answers `{ id, job }` messages with
 * `{ id, ok, rec, x, rss }`. Imported (the builder's in-process path and the inline pass), it only
 * exports `extractFile`.
 *
 * >>> WHY a worker at all while only the regex tier exists: tier 1 (WASM) must run outside the CLI
 * and hook processes (§3.1: WASM memory never shrinks, a parse can hang); the pool, the watchdog
 * and recycling are built and tested now, with regex inside, so tier 1 drops into a proven seam.
 * >>> RESTRICTION (§15.5): the file is opened by `readBytes` (regular files only, no link
 * followed, size checked on the open file). A file over `MAX_PARSE_SIZE` (1.5 MB), or minified
 * (a line over 5,000 chars or a mean line over 300), is recorded by path only (`d: []`).
 */
import { lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { LIMITS } from "./engine/index.mjs";
import { blobId, readBytes } from "./files.mjs";
import { extractRegex } from "./extract/regex.mjs";

const MAX_HASH = 64 * 1024 * 1024;

/** A file too large to hash: a stand-in id from its size and time (never compared with git's). */
const unhashed = (size, mtimeMs) => createHash("sha1").update(`phd-unhashed\0${size}\0${mtimeMs}`).digest("hex");

/** True when a text looks minified or generated in bulk (§3.1). */
export function looksMinified(text) {
  let longest = 0, lines = 1, start = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) { longest = Math.max(longest, i - start); start = i + 1; lines++; }
  longest = Math.max(longest, text.length - start);
  return longest > 5000 || text.length / lines > 300;
}

const pathOnly = (job, b, n) => ({ rec: { p: job.rel, l: job.lang, t: "rx", n, b, pt: null, err: 0, doc: null, imp: [], ext: [], d: [], s: [], r: {} }, x: { imports: [], dotted: [] } });

/**
 * Extract one file with the regex tier.
 * @param {{ rel: string, abs: string, lang: string, project?: { deps?: string[] | Set<string>, frappe?: object | null }, defsOnly?: boolean }} job
 * @returns {{ ok: true, rec: object, x: object, blob: string, size: number, mtimeMs: number } | { ok: false, error: string }}
 */
export function extractFile(job) {
  let st;
  try { st = lstatSync(job.abs); } catch { return { ok: false, error: "gone" }; }
  if (!st.isFile()) return { ok: false, error: "not a regular file" };
  const bytes = readBytes(job.abs, MAX_HASH);
  if (!bytes) {
    if (st.size > MAX_HASH) return { ok: true, ...pathOnly(job, unhashed(st.size, st.mtimeMs), 0), blob: unhashed(st.size, st.mtimeMs), size: st.size, mtimeMs: st.mtimeMs };
    return { ok: false, error: "unreadable" };
  }
  const b = blobId(bytes);
  const base = { ok: true, blob: b, size: bytes.length, mtimeMs: st.mtimeMs };
  if (bytes.length > LIMITS.MAX_PARSE_SIZE) return { ...base, ...pathOnly(job, b, 0) };
  let text = bytes.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const n = text.split("\n").length;
  if (looksMinified(text)) return { ...base, ...pathOnly(job, b, n) };
  const project = { deps: new Set(job.project?.deps || []), frappe: job.project?.frappe || null };
  const out = extractRegex(text, { rel: job.rel, lang: job.lang, project });
  const rec = { p: job.rel, l: job.lang, t: job.lang === "json" ? "json" : "rx", n: out.n, b, pt: null, err: 0, doc: null, imp: [], ext: [], d: out.d, s: out.s, r: job.defsOnly ? {} : out.r };
  return { ...base, rec, x: job.defsOnly ? { imports: [], dotted: [] } : out.x };
}

// ---- the child process ----------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && typeof process.send === "function") {
  process.on("message", (msg) => {
    if (!msg || typeof msg !== "object" || msg.type === "exit") { process.exit(0); return; }
    let reply;
    try { reply = extractFile(msg.job); } catch (e) { reply = { ok: false, error: `extractor failed: ${String(e?.message || e).slice(0, 200)}` }; }
    process.send({ id: msg.id, ...reply, rss: process.memoryUsage().rss });
  });
}
