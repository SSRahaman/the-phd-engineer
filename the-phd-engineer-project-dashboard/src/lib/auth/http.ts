import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { deriveKey } from "../secret";
import { publicOrigin } from "../runtime";
import { csrfOk } from "./policy";
import { clientAddress } from "./clientAddress";

/**
 * Request / response plumbing shared by the sign-in routes: reading a cookie, writing one,
 * the caller's address, and a small signed envelope for values that must survive a redirect
 * through another site (the OAuth "state").
 *
 * >>> RULE: every cookie this app sets is HttpOnly (page script can never read it) and
 * SameSite=Lax (it is not sent on a cross-site POST), and Secure whenever the site is https.
 */

export function readCookie(req: { headers: Headers }, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const v = part.slice(eq + 1).trim();
      try { return decodeURIComponent(v); } catch { return v; }
    }
  }
  return null;
}

export function isHttps(req: Request): boolean {
  return publicOrigin(req).startsWith("https://");
}

export function cookieHeader(req: Request, name: string, value: string, maxAgeSec: number, path = "/"): string {
  const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, "HttpOnly", "SameSite=Lax", `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`];
  if (isHttps(req)) bits.push("Secure");
  return bits.join("; ");
}

export function clearCookieHeader(req: Request, name: string, path = "/"): string {
  return cookieHeader(req, name, "", 0, path);
}

/**
 * The caller's address, for throttling and the audit trail.
 * >>> On Cloud Run the LAST hop is Google's front end, which APPENDS the real client address to
 * `X-Forwarded-For`; anything before it was supplied by the client and can be invented. So the
 * right-most entry is the one to trust — taking the first would let an attacker pick a fresh
 * "address" per request and walk straight past the sign-in throttle.
 * >>> Behind a proxy on the same machine (a Mac mini, a server) the owner can name the header that
 * proxy sets (`PHD_CLIENT_IP_HEADER`); it is believed only from a loopback peer. The rules are in
 * ./clientAddress.ts.
 */
export function clientIp(req: { headers: Headers }): string | null {
  return clientAddress(req).ip;
}

/**
 * The "address" a per-address throttle counts by: an IPv4 address as it is, an IPv6 address by
 * its /64 network (`2001:db8:1:2::/64`). Display and the audit trail keep the full address (`clientIp`).
 * >>> WHY the /64: an IPv6 line is normally given a whole /64 — 2^64 addresses — so counting per
 * full address would hand anyone with IPv6 an endless supply of fresh "addresses", each with a
 * fresh allowance. An IPv4-mapped address (`::ffff:192.0.2.1`) is its IPv4 address. Anything that
 * does not parse is counted as given.
 */
export function throttleAddress(ip: string | null): string {
  if (!ip) return "?";
  let a = ip.trim().toLowerCase();
  if (a.startsWith("[")) a = a.slice(1, a.includes("]") ? a.indexOf("]") : undefined);
  if (a.includes("%")) a = a.slice(0, a.indexOf("%")); // a zone id (fe80::1%eth0) names an interface, not a network
  if (!a.includes(":")) return a;
  const v4 = /^(?:(?:0{1,4}:){5}|::(?:0{1,4}:)?)ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4) return v4[1];
  const halves = a.split("::");
  if (halves.length > 2) return a;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const width = (g: string[]) => g.length + (g.length && g[g.length - 1].includes(".") ? 1 : 0); // a trailing dotted IPv4 fills two groups
  const missing = 8 - width(head) - width(tail);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return a;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail].slice(0, 4);
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return a;
  return `${groups.map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

export function userAgent(req: { headers: Headers }): string | null {
  const ua = req.headers.get("user-agent");
  return ua ? ua.slice(0, 300) : null;
}

/** A human label for a session row: "Chrome on macOS", from the User-Agent. Display only. */
export function describeAgent(ua: string | null): string {
  if (!ua) return "Unknown browser";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

/**
 * `payload.signature` — a value the BROWSER carries for us between two of our own requests.
 * It is signed, not encrypted: do not put a secret in it. `purpose` keys the signature, so an
 * envelope minted for one job is not valid for another.
 */
export function sealEnvelope(purpose: string, data: Record<string, unknown>, ttlSec: number): string {
  const payload = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + ttlSec * 1000 }), "utf8").toString("base64url");
  const sig = createHmac("sha256", deriveKey(purpose)).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function openEnvelope<T = Record<string, unknown>>(purpose: string, raw: string | null): T | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const want = createHmac("sha256", deriveKey(purpose)).update(payload).digest();
  let given: Buffer;
  try { given = Buffer.from(raw.slice(dot + 1), "base64url"); } catch { return null; }
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T & { exp?: number };
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * "This browser has signed in to this account before" — a signed, HttpOnly cookie set on every
 * successful sign-in, sent only to `/api/auth/*`.
 *
 * >>> WHY: the password throttle has a ceiling per ACCOUNT that does not depend on the address
 * (rotating addresses — a botnet, an IPv6 /64 — must not reset the guessing budget). A hard
 * account-wide ceiling alone would let anyone lock the owner out by failing on purpose from a
 * handful of addresses. A browser carrying this marker for the account is counted against its OWN
 * small bucket instead, so the owner's usual browsers keep working during such an attack
 * (the "device cookie" defence). It proves nothing by itself: the password is still checked, and
 * only someone who already signed in to the account can hold one.
 * >>> It holds a hash of the email (never the email) and a random id that names its bucket.
 */
export const KNOWN_BROWSER_COOKIE = "phd_known";
const KNOWN_BROWSER_SEC = 365 * 86_400;
const emailTag = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("base64url").slice(0, 22);

export function knownBrowserCookie(req: Request, email: string): string {
  const sealed = sealEnvelope("known-browser", { e: emailTag(email), n: randomBytes(12).toString("base64url") }, KNOWN_BROWSER_SEC);
  return cookieHeader(req, KNOWN_BROWSER_COOKIE, sealed, KNOWN_BROWSER_SEC, "/api/auth");
}

/** The marker's id when this browser signed in to `email` before; null when it did not (or the cookie is not ours). */
export function knownBrowser(req: { headers: Headers }, email: string): string | null {
  const m = openEnvelope<{ e?: unknown; n?: unknown }>("known-browser", readCookie(req, KNOWN_BROWSER_COOKIE));
  return m && m.e === emailTag(email) && typeof m.n === "string" ? m.n : null;
}

/**
 * Where to send someone after sign-in. Only a path on THIS site is accepted.
 * >>> WHY: `?next=https://evil.example` after a genuine sign-in is a phishing gift — the address
 * bar showed our login page, so the user trusts whatever comes next. `//host` and `/\host` are
 * the classic ways a "path" turns into another site.
 * >>> WHY resolve instead of pattern-match: the browser follows what the WHATWG URL parser makes
 * of the string, not the string. That parser drops tab / CR / LF anywhere, reads `\` as `/` and
 * resolves dot segments — `/<TAB>/evil.example` and `/.//evil.example` both become `//evil.example`.
 * So control characters and backslashes are refused outright, the rest is resolved against a
 * placeholder origin, and what comes back must still be on that origin AND not start with `//`
 * (a resolved `/.//x` has the path `//x`, which a browser would read as a host).
 */
const NEXT_BASE = "https://next.invalid";

export function safeNext(next: unknown): string {
  const s = typeof next === "string" ? next : "";
  if (!s.startsWith("/") || s.length > 2000 || /[\u0000-\u001f\u007f\\]/.test(s)) return "/";
  let u: URL;
  try { u = new URL(s, NEXT_BASE); } catch { return "/"; }
  const path = u.pathname + u.search + u.hash;
  if (u.origin !== NEXT_BASE || !path.startsWith("/") || path.startsWith("//")) return "/";
  return path;
}

/**
 * Was this state-changing request sent by OUR pages? (The CSRF origin check, for the public
 * `/api/auth/*` routes that set a cookie — the proxy does the same for every private route.)
 */
export function fromOurPages(req: Request): boolean {
  const origin = publicOrigin(req);
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  return csrfOk(req.headers, [origin, ...(host ? [`https://${host}`, `http://${host}`] : [])]);
}

/** A JSON response that also sets cookies. */
export function jsonWithCookies(data: unknown, cookies: string[], status = 200): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(data), { status, headers });
}

/** A redirect that also sets cookies. */
export function redirectWithCookies(location: string, cookies: string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}
