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
