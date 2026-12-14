/**
 * What TYPE a stored file is, and the headers its bytes are served with — decided in ONE place.
 *
 * >>> WHY: the Drive and asset uploads used to keep the request's Content-Type whenever the name's
 * extension was unknown, and the byte routes echoed it back. A write-scope caller could store
 * `text/html` and get a page that ran on the dashboard's own origin with the owner's session the
 * moment the owner opened the link. `image/svg+xml; charset=utf-8` slipped past both the SVG
 * sanitiser and the sandbox, because each compared the exact string.
 *
 * >>> RULE (upload): a stored type comes ONLY from the name's extension through FILE_TYPES; any
 * other name is `application/octet-stream`. A request header never chooses it.
 * >>> RULE (serve): the stored type is not trusted either — files stored before this rule may carry
 * anything. It is normalised and re-checked against the same list at read time, and every response
 * is `nosniff` + a sandbox CSP. Only raster images and PDFs are shown inline; everything else
 * (SVG and text included) is an attachment. An <img> ignores Content-Disposition, so pictures still
 * display wherever the app embeds them.
 */

export const SVG = "image/svg+xml";
export const OCTET = "application/octet-stream";

/** extension → the type a file with that name is stored as. Nothing outside this list is typed. */
export const FILE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
  svg: SVG,
  pdf: "application/pdf",
  txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv",
};

const KNOWN = new Set(Object.values(FILE_TYPES));
/** Shown in the tab when opened: none of these can run script, and the browser renders them itself. */
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon", "application/pdf"]);
/** Served as plain text, so no browser ever treats a stored .md / .json / .csv as anything but text. */
const TEXT = new Set(["text/plain", "text/markdown", "application/json", "text/csv"]);

/**
 * >>> RESTRICTION: `default-src 'none'` + `sandbox` means a served file can never run script or reach
 * the app's origin, even when someone opens it directly. `style-src 'unsafe-inline'` is kept only so
 * an SVG's own style attributes still paint; inline styles cannot execute anything.
 */
export const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** The lower-cased extension of a file name, or "" when it has none. */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** A media type with its parameters stripped and lower-cased: "Image/SVG+XML; charset=utf-8" → "image/svg+xml". */
export function mediaType(v: unknown): string {
  return typeof v === "string" ? v.split(";")[0].trim().toLowerCase() : "";
}

/** True for an SVG type however it was spelled (case, parameters, spaces). */
export function isSvg(v: unknown): boolean {
  return mediaType(v) === SVG;
}

/** The type to STORE for an uploaded file, from its name alone. */
export function typeForName(name: string): string {
  return FILE_TYPES[extOf(name)] ?? OCTET;
}

/** The type to SERVE for a stored type: re-checked against the list, text flattened to text/plain. */
export function servedType(stored: unknown): string {
  const t = mediaType(stored);
  if (!KNOWN.has(t)) return OCTET;
  return TEXT.has(t) ? "text/plain; charset=utf-8" : t;
}

/** `attachment` with a file name any browser accepts: an ASCII fallback plus the UTF-8 form. */
export function attachmentDisposition(name: string): string {
  const n = name.slice(0, 160);
  const ascii = n.replace(/[^\x20-\x7e]|["\\]/gu, "_").trim() || "file";
  let utf8 = "";
  // A lone surrogate (a name set through the API) makes encodeURIComponent throw: the ASCII form is enough then.
  try { utf8 = encodeURIComponent(n).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`); } catch { /* ascii only */ }
  return `attachment; filename="${ascii}"${utf8 ? `; filename*=UTF-8''${utf8}` : ""}`;
}

/**
 * The headers for serving a stored file's bytes.
 * >>> RULE: every route that returns stored bytes builds its headers here and nowhere else.
 */
export function fileHeaders(stored: unknown, opts: { name: string; cache: string; download?: boolean }): Record<string, string> {
  const type = servedType(stored);
  const headers: Record<string, string> = {
    "content-type": type,
    "cache-control": opts.cache,
    "x-content-type-options": "nosniff",
    "content-security-policy": FILE_CSP,
  };
  if (opts.download || !INLINE.has(type)) headers["content-disposition"] = attachmentDisposition(opts.name);
  return headers;
}
