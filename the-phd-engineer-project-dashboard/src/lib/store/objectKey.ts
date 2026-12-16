/**
 * The object-key path guard — shared by EVERY ObjectStore adapter.
 *
 * >>> WHY one module: a key reaches the store from the API and is untrusted. On disk an unguarded
 * `../../etc/passwd` escapes the object root; in a bucket it would not escape anything, but it
 * WOULD name a different object than the one the filesystem adapter stores for the same key. Both
 * adapters clean a key with the same function, so a key means the same object on a laptop and in
 * the cloud, and a workspace can be copied between the two byte for byte.
 *
 * >>> RESTRICTION (path-guard): never build a path or an object name from a raw key. Every adapter
 * calls `cleanObjectKey` (or `cleanObjectPrefix` for a listing) first.
 *
 * >>> RESTRICTION: no imports, no side effects — pure string functions.
 */

function cleanSegments(raw: string): string[] {
  return raw
    .replace(/\0/g, "")                    // a NUL byte truncates a path in native code — never let one through
    .replace(/\\/g, "/")                   // a Windows separator is a separator
    .replace(/^([a-zA-Z]:)?\/+/, "")       // "C:/…" and "/abs/…" are re-rooted, not honoured
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..");
}

/** The canonical form of an object key: forward slashes, no empty / `.` / `..` segments, never absolute. Throws when nothing is left. */
export function cleanObjectKey(key: string): string {
  const cleaned = cleanSegments(key).join("/");
  if (!cleaned) throw new Error("empty object key");
  return cleaned;
}

/**
 * The canonical form of a listing prefix. Cleaned exactly like a key, except that it may be empty
 * (list everything) and a trailing slash survives — "rich/" names the folder, "rich" also matches
 * "richard.png".
 */
export function cleanObjectPrefix(prefix: string): string {
  const cleaned = cleanSegments(prefix).join("/");
  return cleaned && /[\\/]$/.test(prefix.replace(/\0/g, "")) ? `${cleaned}/` : cleaned;
}

/**
 * The only key prefixes a signed URL may ever be made for.
 *
 * >>> WHY the adapters check this themselves: a signed URL lets a CLIENT talk to the bucket with
 * no further check by this app. A signed PUT that could name any key could overwrite a Drive file
 * or a published skill; a signed GET that could name any key would hand out any stored byte. So
 * the prefix is fixed here, below every caller: an upload can only land in the staging area
 * (where every file is re-hashed before it counts), and a download can only be a content-addressed
 * skill blob.
 */
export const SIGNED_PUT_PREFIX = "skills/staging/";
export const SIGNED_GET_PREFIX = "skills/blobs/";

/** The cleaned key, when a signed URL of this kind may be made for it. Throws otherwise. */
export function assertSignable(kind: "put" | "get", key: string): string {
  const cleaned = cleanObjectKey(key);
  const prefix = kind === "put" ? SIGNED_PUT_PREFIX : SIGNED_GET_PREFIX;
  if (!cleaned.startsWith(prefix) || cleaned.length === prefix.length) {
    throw new Error(`a signed ${kind === "put" ? "upload" : "download"} URL is only made for a key under ${prefix}`);
  }
  return cleaned;
}

/** A byte range `start..end`, both inclusive, as whole non-negative numbers. Throws on anything else. */
export function cleanByteRange(start: number, end: number): { start: number; end: number } {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new RangeError("a byte range is start..end, whole numbers, with 0 <= start <= end");
  }
  return { start, end };
}

/** How long a signed URL may live, in whole seconds (Cloud Storage's V4 limit is seven days). Throws outside 1..604800. */
export function cleanExpiry(expiresSec: number): number {
  if (!Number.isSafeInteger(expiresSec) || expiresSec < 1 || expiresSec > 604_800) {
    throw new RangeError("a signed URL lives between 1 second and 7 days");
  }
  return expiresSec;
}

/**
 * The folders the sweep of unused files works in — the ONLY keys `deleteIfOlder` accepts.
 *
 * >>> WHY the adapters check this themselves: `deleteIfOlder` promises that a write landing while
 * it runs always wins. Cloud Storage and a disk can keep that promise for any key. An S3-style
 * store cannot do it alone (it has no "delete only if unchanged since"), so there every WRITER
 * under these folders checks for a running sweep after its write (s3Objects.ts). A key outside
 * them has no writer that checks, so sweeping it would be unsafe on that backend. Refusing it on
 * every backend keeps the three adapters the same: code tried on a laptop cannot start deleting
 * unprotected keys in a bucket.
 */
export const SWEPT_PREFIXES: readonly string[] = ["skills/blobs/", "skills/manifests/", "skills/staging/"];

/** Is this CLEANED key inside one of the swept folders? */
export function isSweptKey(cleaned: string): boolean {
  return SWEPT_PREFIXES.some((p) => cleaned.startsWith(p) && cleaned.length > p.length);
}

/** Throws unless the cleaned key may be given to `deleteIfOlder`. */
export function assertSweepable(cleaned: string): void {
  if (!isSweptKey(cleaned)) {
    throw new Error(`deleteIfOlder only removes keys under ${SWEPT_PREFIXES.join(", ")}; ${JSON.stringify(cleaned)} is not one of them`);
  }
}

/**
 * Reserved: where the S3 adapter keeps the short-lived markers of a running sweep
 * (`.sweeps/<key>/<random>`). Never listed, never a caller's key.
 */
export const SWEEP_MARKER_PREFIX = ".sweeps/";
