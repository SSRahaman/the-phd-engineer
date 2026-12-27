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
const PUBLIC_EXACT = new Set(["/shared", "/api/shared", "/login", "/setup", "/api/health", "/manifest.webmanifest", "/robots.txt"]);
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
const ADMIN_PREFIXES = ["/api/settings", "/api/cloud", "/api/shares"];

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
 * Which computer a request of `phd` comes from (0.3.6 and later).
 * >>> RULE: it can only stop a request, when that computer is marked offline (#card1569). It gives no right and is
 * proof of nothing: anybody can write a header. An access key goes on speaking for its person (auth/authenticate.ts).
 */
export const DEVICE_HEADER = "x-phd-device";

/** The id of a computer, made by `phd`. Never `__x__`: the store keeps such names for itself and throws, and every request that named one failed. */
export const DEVICE_ID = /^(?!__.*__$)[A-Za-z0-9._-]{6,80}$/;

/** What a computer that is marked offline in Devices is told, whatever it asks for (#card1433). `phd` shows the sentence as it is. */
export const DEVICE_PAUSED = Object.freeze({ error: "Device is offline. Resume it in Devices.", code: "device_paused" });

/**
 * With which status. >>> WHY not 403 on these two: every installed `phd` (0.3.2 to 0.3.5) keeps a 403 there for good.
 * It takes a new device id (`POST /api/devices`), or never offers that session again (`/api/claude/sync`), also after Resume.
 */
export function pausedStatus(pathname: string): 403 | 423 {
  return pathname === "/api/devices" || pathname === "/api/claude/sync" ? 423 : 403;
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
/** The most characters of a Drive file the page shows and takes in one save. A longer file is changed on a computer. */
export const MAX_DRIVE_TEXT = 500_000;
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

/** What a person reads below the name of a file that was not uploaded, or beside a button. The browser says it too, before it sends. */
export const tooLargeText = (max: number, sent?: number): string =>
  `This is too large${sent ? ` (${sizeLabel(sent)})` : ""}. At most ${sizeLabel(max)} can be sent at once. Nothing was saved.`;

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
    // The look behind makes a run of slashes one try. Anyone can send this header, 16 KB of it (#card1565).
    const plain = (o: string) => o.replace(/(?<!\/)\/+$/, "").toLowerCase();
    return ownOrigins.some((o) => plain(o) === plain(origin));
  }
  return headers.get("sec-fetch-site") === "same-origin";
}

/* ── the sign-in-free local dashboard: which names it answers to ─────────────────────────────

  With no sign-in, the dashboard trusts a browser request that says `Sec-Fetch-Site: same-origin`
  (lib/api.ts `guard`). That is sound only while "same origin" means "a page this dashboard
  served to its owner".

  >>> WHY it is not always so (DNS rebinding): a website the owner merely VISITS can be served from
  `evil.example:3000`, then have that name re-point to 127.0.0.1. The browser still calls the page
  and its requests "same origin" — they now reach this dashboard, with no credential to forge
  because none is asked for. The page could read every project and call every write tool.

  >>> WHAT stops it: the `Host` header. Page script cannot set it, and under rebinding it carries
  the attacker's name. So the sign-in-free dashboard answers only to names that CANNOT be pointed
  at this computer from the public internet. (The MCP transport asks for the same thing: an
  invalid `Origin` must get 403 — 2025-11-25, Streamable HTTP, Security Warning.)

  >>> RESTRICTION: this is for the sign-in-free posture only. With sign-in, the credential is the
  proof and the name is free (a Cloud Run address, a custom domain).
*/

/** Suffixes nobody can register in public DNS (RFC 6761, 6762, 8375; ICANN reserved `.internal`). */
const PRIVATE_SUFFIXES = ["localhost", "local", "test", "internal", "home.arpa"];
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^\[[0-9a-f:.]{2,45}\]$/;
const DNS_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

/** The name in a `Host` header (or a URL's host): lower case, no port, no final dot. Null when it is not a host at all. */
export function hostnameOf(hostHeader: string): string | null {
  const h = hostHeader.trim().toLowerCase();
  if (!h || h.length > 300) return null;
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    const name = h.slice(0, end + 1);
    return IPV6.test(name) ? name : null;
  }
  const m = /^([a-z0-9._-]*[a-z0-9_-])\.?(?::\d{1,5})?$/.exec(h);
  return m && DNS_NAME.test(m[1]) ? m[1] : null;
}

/**
 * Can this name be pointed at this computer by someone on the public internet? False = private.
 *
 * Private: an IP address written out (a rebinding attack needs a NAME to re-point); a one-word
 * name (`mac-mini` — resolved by this network, never by public DNS); a name under a suffix
 * nobody can register (`.localhost`, `.local`, `.test`, `.internal`, `.home.arpa`).
 */
export function isPrivateHostname(name: string): boolean {
  if (IPV4.test(name) || IPV6.test(name)) return true;
  if (!DNS_NAME.test(name)) return false;
  if (!name.includes(".")) return true;
  return PRIVATE_SUFFIXES.some((s) => name.endsWith(`.${s}`));
}

/**
 * May the sign-in-free dashboard answer this request? `allowed` are extra names the owner listed
 * (`PHD_ALLOWED_HOSTS`, and the host of `PHD_PUBLIC_URL`).
 *
 * Every name the request states must pass: `Host`; `X-Forwarded-Host` when present (a local
 * reverse proxy may have rewritten `Host`); and `Origin` when the browser sent one.
 * >>> RULE: `X-Forwarded-Host` can only make this stricter. Page script CAN set that header, so it
 * is never accepted in place of `Host`.
 */
export function localRequestOk(headers: { get(name: string): string | null }, allowed: readonly string[]): boolean {
  const ok = (raw: string | null | undefined): boolean => {
    const name = raw ? hostnameOf(raw) : null;
    return !!name && (isPrivateHostname(name) || allowed.includes(name));
  };
  if (!ok(headers.get("host"))) return false;
  const forwarded = headers.get("x-forwarded-host");
  if (forwarded && !forwarded.split(",").every((part) => ok(part))) return false;
  const origin = headers.get("origin");
  if (origin && origin !== "null") {
    let url: URL;
    try { url = new URL(origin); } catch { return false; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (!ok(url.host)) return false;
  }
  return true;
}

/** What a refused request is told. No part of the request is echoed back. */
export const HOST_REFUSED =
  "This dashboard is running without sign-in, so it answers only on localhost, an IP address, a one-word computer name, " +
  "or a name ending in .local, .test, .internal or .home.arpa. To use another name, list it in PHD_ALLOWED_HOSTS. " +
  "If the dashboard can be reached from outside this computer, turn sign-in on with PHD_AUTH=required.";
