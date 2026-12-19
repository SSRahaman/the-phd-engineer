/**
 * Canonical JSON and content addresses for code-map objects (§10.2).
 *
 * The device hashes an object, the server rebuilds it field by field and hashes it again; the two
 * keys must agree byte for byte on any machine. So the text form is fixed here:
 * - object keys sorted by UTF-16 code unit, recursively (`Array.prototype.sort`'s own order);
 * - arrays in order, no whitespace, strings exactly as `JSON.stringify` writes them;
 * - integers only.
 *
 * >>> WHY integers only: float formatting is the one place two JSON writers can disagree
 * (`1e21`, `0.1 + 0.2`, `-0`). Weights are stored ×1000 (`wMilli`) and ranks ×1e9 (`rankMicro`),
 * so nothing in a snapshot needs a fraction. A float is refused, never rounded: rounding here
 * would hide a builder bug and still change the key.
 * >>> RESTRICTION: pure (the only import is `node:crypto` for SHA-256). The dashboard runs a copy.
 */
import { createHash } from "node:crypto";
import { LIMITS } from "./contract.mjs";

export class CanonicalError extends Error {
  constructor(message, at) {
    super(`${message} at ${at || "(root)"}`);
    this.name = "CanonicalError";
    this.at = at;
  }
}

/** The canonical text of `value`. Throws `CanonicalError` for anything that has no canonical form. */
export function canonical(value) {
  const out = [];
  write(value, "", out, 0);
  return out.join("");
}

function write(v, at, out, depth) {
  // >>> RESTRICTION: objects deeper than this are not code-map shapes; refuse instead of
  // recursing until the stack overflows on a hostile body.
  if (depth > 32) throw new CanonicalError("nested too deeply", at);
  if (v === null) { out.push("null"); return; }
  switch (typeof v) {
    case "boolean": out.push(v ? "true" : "false"); return;
    case "string": out.push(JSON.stringify(v)); return;
    case "number":
      if (!Number.isSafeInteger(v)) throw new CanonicalError(Number.isInteger(v) ? "integer beyond 2^53" : "not an integer", at);
      out.push(String(v === 0 ? 0 : v)); // -0 → "0", as JSON.stringify would
      return;
    case "object": {
      if (Array.isArray(v)) {
        out.push("[");
        for (let i = 0; i < v.length; i++) {
          if (i) out.push(",");
          if (!(i in v)) throw new CanonicalError("sparse array", `${at}[${i}]`);
          write(v[i], `${at}[${i}]`, out, depth + 1);
        }
        out.push("]");
        return;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new CanonicalError("not a plain object", at);
      const keys = Object.keys(v).sort();
      out.push("{");
      keys.forEach((k, i) => {
        if (v[k] === undefined) throw new CanonicalError("undefined value", `${at}.${k}`);
        if (i) out.push(",");
        out.push(JSON.stringify(k), ":");
        write(v[k], `${at}.${k}`, out, depth + 1);
      });
      out.push("}");
      return;
    }
    default:
      throw new CanonicalError(`a ${typeof v} has no JSON form`, at);
  }
}

/** Lowercase hex SHA-256 of a string's UTF-8 bytes. */
export const sha256 = (s) => createHash("sha256").update(String(s), "utf8").digest("hex");

/**
 * `{ text, key, bytes }` for an object: its canonical text, its content address and the length of
 * that text in UTF-8 bytes (what `MAX_OBJECT_BYTES` and the upload batches count).
 */
export function encodeObject(value) {
  const text = canonical(value);
  return { text, key: sha256(text), bytes: utf8Length(text) };
}

export const objectKey = (value) => sha256(canonical(value));

const encoder = new TextEncoder();
/** The length of a string in UTF-8 bytes. */
export const utf8Length = (s) => encoder.encode(s).length;

/** The smallest power of two ≥ n (n ≥ 1). */
export function pow2ceil(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** N_f / N_r of §10.2: clamp(pow2ceil(count / per), 1, 256). */
export function shardCount(count, per) {
  return Math.min(LIMITS.MAX_SHARDS, Math.max(1, pow2ceil(Math.ceil(Math.max(0, count) / per))));
}
export const filesShardCount = (files) => shardCount(files, LIMITS.FILES_PER_SHARD);
export const refsShardCount = (entries) => shardCount(entries, LIMITS.REF_ENTRIES_PER_SHARD);

/** The shard a path or name lives in: `parseInt(sha256(s).slice(0, 8), 16) % N` (§10.2). */
export const shardOf = (s, n) => parseInt(sha256(s).slice(0, 8), 16) % n;

/**
 * Cut rows into chunks of at most `maxRows` rows and at most `maxBytes` canonical bytes each
 * (§10.2: a `defs`, `edges` or `docs` chunk closes at whichever comes first; a row is never split).
 * `make(rows, i)` builds the object for chunk `i`. Returns the objects in order.
 * >>> WHY measured, not estimated: a defs row averages 89 B but a long signature can be 300 B, so
 * only the canonical length itself proves a chunk fits.
 */
export function chunkRows(rows, make, { maxRows = LIMITS.MAX_CHUNK_ROWS, maxBytes = LIMITS.MAX_CHUNK_BYTES } = {}) {
  // the empty object's own text; the chunk index is written with room for six digits
  const shell = utf8Length(canonical(make([], 999_999)));
  const chunks = [];
  let cur = [];
  let size = shell;
  for (const row of rows) {
    const len = utf8Length(canonical(row));
    if (cur.length && (cur.length >= maxRows || size + 1 + len > maxBytes)) {
      chunks.push(cur);
      cur = [];
      size = shell;
    }
    size += len + (cur.length ? 1 : 0);
    cur.push(row);
  }
  if (cur.length || !chunks.length) chunks.push(cur);
  return chunks.map((c, i) => make(c, i));
}
