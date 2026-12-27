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
 * is `nosniff` + a sandbox CSP. Only raster images are shown inline; everything else (SVG, PDF and
 * text included) is an attachment. An <img> ignores Content-Disposition, so pictures still display
 * wherever the app embeds them.
 * >>> RULE (lookup): every table here is read through `ownType` — an own-key lookup. A plain
 * `TABLE[ext]` turns `x.__proto__` into Object.prototype and `x.constructor` into the Object
 * function, which were stored as the file's "type" and crashed every listing that showed it.
 */

export const SVG = "image/svg+xml";
export const OCTET = "application/octet-stream";

/**
 * Code, config and log files people keep in the Drive. They are stored as `text/plain` so the Drive's
 * viewer shows their text (GET /api/drive/{id} returns text content as JSON).
 * >>> WHY text/plain and not text/html, text/javascript or text/xml: the bytes are only ever served
 * as `text/plain; charset=utf-8`, as an attachment, with nosniff and the sandbox, so an .html or .js
 * file is never rendered or run, only read.
 */
const PLAIN_TEXT = [
  "log", "yaml", "yml", "xml", "html", "htm", "css", "scss", "sass", "less",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "kts", "swift", "php", "cs",
  "c", "h", "cc", "cpp", "hpp", "sh", "bash", "zsh", "toml", "ini", "cfg", "conf", "sql", "tsv",
  "diff", "patch", "pl", "lua", "scala", "hs", "vue", "svelte", "mdx", "tex", "rst", "vtt", "ics", "vcf",
  "jsonl", "ndjson", "properties", "gradle", "tf", "graphql", "proto",
];

/** extension → the type a file with that name is stored as. Nothing outside this list is typed. */
export const FILE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
  avif: "image/avif", bmp: "image/bmp",
  svg: SVG,
  pdf: "application/pdf",
  txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv",
  ...Object.fromEntries(PLAIN_TEXT.map((ext) => [ext, "text/plain"])),
});

/** `table[key]` for the table's OWN keys only, never Object.prototype's (`__proto__`, `constructor`, `toString`…). */
export function ownType(table: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

const KNOWN = new Set(Object.values(FILE_TYPES));
/**
 * Shown in the tab when opened: raster images, which cannot run script and the browser draws itself.
 * >>> WHY not PDF: the sandbox CSP every stored file carries disables plugins, and a browser's PDF
 * viewer is one, so a PDF opened inline showed a blank page. It downloads instead and opens in the
 * person's own viewer.
 */
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon", "image/avif", "image/bmp"]);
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
  return ownType(FILE_TYPES, extOf(name)) ?? OCTET;
}

/** The type to SERVE for a stored type: re-checked against the list, text flattened to text/plain. */
export function servedType(stored: unknown): string {
  const t = mediaType(stored);
  if (!KNOWN.has(t)) return OCTET;
  return TEXT.has(t) ? "text/plain; charset=utf-8" : t;
}

/** `attachment` with a file name any browser accepts: an ASCII fallback plus the UTF-8 form. */
export function attachmentDisposition(name: string): string {
  const n = [...name].slice(0, 200).join("");   // longer than any name of the Drive with its number (lib/fileName.ts), so the ending stays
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
