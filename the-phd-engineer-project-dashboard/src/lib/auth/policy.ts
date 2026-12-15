import type { Scope } from "./principal";

/**
 * The request POLICY `src/proxy.ts` enforces — pure functions, no I/O, no Next imports, so the
 * rules that decide "public or not", "read or write" and "is this a forged cross-site post" are
 * unit-tested directly (test/authPolicy.test.ts) instead of only through a running server.
 *
 * >>> RULE: secure by default. A path is PRIVATE unless it is listed here; a method is a WRITE
 * unless it is a safe method or listed here. Adding a route never opens it by accident.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Paths that answer WITHOUT a signed-in caller. Each has its own reason:
 *  - /login, /setup                  the way in (and the one-time owner claim / an invitation link)
 *  - /manifest.webmanifest, icons    what a phone fetches to install the app — names and pictures only
 *  - /api/health                     uptime checks carry no credential
 *  - /api/auth/*                     sign-in, sign-out, OAuth provider callbacks, "who am I"
 *  - /api/oauth/*                    the OAuth 2.1 server's machine endpoints (token, register,
 *                                    device code) — each authenticates by its own protocol
 *  - /.well-known/*                  OAuth discovery metadata an MCP client fetches first
 *  - /api/cron/*                     Cloud Scheduler — authenticated by PHD_CRON_SECRET in the handler
 * >>> RESTRICTION: every handler under a public prefix must do its OWN authentication where it
 * needs one. Nothing that returns workspace data may live under these prefixes.
 */
const PUBLIC_EXACT = new Set(["/login", "/setup", "/api/health", "/manifest.webmanifest", "/robots.txt"]);
/** The app's own icons (Next serves `app/icon.*` and `app/apple-icon.*` here): a phone asks for them before sign-in when installing. */
const PUBLIC_ICONS = /^\/(icon|apple-icon)[\w-]*(\.(svg|png|ico))?$/;
const PUBLIC_PREFIXES = ["/api/auth/", "/api/oauth/", "/.well-known/", "/api/cron/"];

/**
 * The public-path rules as data, for the production body guard's drift test (test/secLimits2.test.ts
 * checks server/bodyGuard.cjs against every entry). Copies: changing them changes nothing here.
 */
export const PUBLIC_PATH_RULES = Object.freeze({
  exact: Object.freeze([...PUBLIC_EXACT]),
  prefixes: Object.freeze([...PUBLIC_PREFIXES]),
});

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname) || PUBLIC_ICONS.test(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * POST endpoints that only READ (a JSON-RPC envelope, a lookup with a body). A read-only token
 * may call them; the handler enforces anything finer (the MCP endpoint checks each TOOL's scope).
 */
const READ_POSTS = new Set(["/api/mcp", "/api/agent/resolve"]);

/**
 * Requests the proxy lets through WITHOUT a credential even though the path is private: the CORS
 * preflight of the MCP endpoint. A browser sends `OPTIONS` with no `Authorization` header and no
 * cookie by design; refusing it would make the endpoint unusable from any browser-based MCP
 * client. A preflight carries no data and changes nothing — the real request is still authenticated.
 */
export function isOpenPreflight(pathname: string, method: string): boolean {
  return method.toUpperCase() === "OPTIONS" && pathname === "/api/mcp";
}

/** Whole areas only an admin may touch, whatever the method. Finer rules live in the handlers. */
const ADMIN_PREFIXES = ["/api/settings", "/api/cloud"];

export function requiredScope(pathname: string, method: string): Scope {
  if (ADMIN_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) return "admin";
  if (SAFE_METHODS.has(method.toUpperCase())) return "read";
  if (READ_POSTS.has(pathname)) return "read";
  return "write";
}

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Largest request body accepted, by path — counted on the bytes that ARRIVE, not on what
 * Content-Length says (src/proxy.ts and readJson both count).
 *
 * >>> WHY three limits:
 *  - 64 KB for every public path and every page. Anyone on the internet can send these a body
 *    without signing in, and none needs more: a sign-in form, an OAuth form or client metadata
 *    (RFC 7591 documents are a few KB), a device-code request. No page takes a body at all.
 *  - 8 MB for a signed-in JSON route — it clears every JSON body this API takes.
 *  - 32 MB for file uploads, which is also Cloud Run's own HTTP/1 request ceiling, so a larger
 *    upload could never arrive anyway. (next.config.ts sets `proxyClientMaxBodySize` just above it;
 *    see there.)
 * >>> WHY an OPTIONS request gets 64 KB on every path: a CORS preflight carries no data, and the
 * MCP endpoint's preflight is let through WITHOUT a credential (isOpenPreflight). With the path's
 * 8 MB, anyone could make the server hold 8 MB per connection by sending one and pausing.
 * >>> RULE: a check on Content-Length alone is not a limit. A chunked request — and an HTTP/2
 * request Cloud Run forwards — has none, and a header check then compares the body against 0.
 * >>> RULE: server/bodyGuard.cjs (the production server's guard, plain CommonJS outside Next's
 * bundle) keeps a copy of this table. Change both together; test/secLimits2.test.ts compares them.
 */
export const MAX_PUBLIC_BODY = 64_000;
export const MAX_JSON_BODY = 8_000_000;
export const MAX_UPLOAD_BODY = 32_000_000;
// The transcript sync is JSON, but its `chunk` is up to 4 MB of JSONL — or one line of up to 24 MiB
// sent alone — which, escaped inside a JSON string (every quote doubles), passes 8 MB. It gets the
// upload limit; the device agent never sends a sync request over 32,000,000 bytes.
// (/api/projects/:id/logo is NOT here: it takes JSON `{ assetId }` naming an asset already uploaded.)
const UPLOAD_PATHS = [
  /^\/api\/uploads$/, /^\/api\/drive\/upload$/, /^\/api\/projects\/[^/]+\/assets$/, /^\/api\/claude\/sync$/,
  // The skills library: a .zip in one request, and one part of a file in an upload session.
  /^\/api\/skills\/import$/, /^\/api\/skills\/uploads\/[^/]+\/blobs\/[^/]+$/,
];
/** The upload paths' patterns, for the guard's drift test (see PUBLIC_PATH_RULES). */
export const UPLOAD_PATH_PATTERNS: readonly string[] = Object.freeze(UPLOAD_PATHS.map((re) => re.source));

export function maxBodyFor(pathname: string, method?: string): number {
  if (method?.toUpperCase() === "OPTIONS") return MAX_PUBLIC_BODY;
  if (UPLOAD_PATHS.some((re) => re.test(pathname))) return MAX_UPLOAD_BODY;
  if (!pathname.startsWith("/api/") || isPublicPath(pathname)) return MAX_PUBLIC_BODY;
  return MAX_JSON_BODY;
}

/** A body size for a person to read in an error message: "64 KB", "8 MB", "12.3 MB". */
export function sizeLabel(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

/**
 * Cross-site request forgery check for a COOKIE-authenticated, state-changing request.
 *
 * >>> WHY only cookies: a browser attaches a cookie to a request another site triggers; it never
 * attaches an `Authorization` header on its own. So a bearer-token request cannot be forged this
 * way, while a cookie request must prove it was sent by OUR pages.
 * The proof is the `Origin` header (set by the browser, not settable by page script) matching one
 * of our own origins. When a browser omits `Origin` we accept only an explicit
 * `Sec-Fetch-Site: same-origin`; with neither, the request is refused.
 */
export function csrfOk(headers: { get(name: string): string | null }, ownOrigins: readonly string[]): boolean {
  const origin = headers.get("origin");
  if (origin && origin !== "null") {
    const norm = origin.replace(/\/+$/, "").toLowerCase();
    return ownOrigins.some((o) => o.replace(/\/+$/, "").toLowerCase() === norm);
  }
  return headers.get("sec-fetch-site") === "same-origin";
}
