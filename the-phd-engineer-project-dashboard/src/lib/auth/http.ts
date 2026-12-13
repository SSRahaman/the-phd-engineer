import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveKey } from "../secret";
import { publicOrigin } from "../runtime";
import { csrfOk } from "./policy";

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
 */
export function clientIp(req: { headers: Headers }): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1].slice(0, 64);
  }
  return null;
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
 * Where to send someone after sign-in. Only a path on THIS site is accepted.
 * >>> WHY: `?next=https://evil.example` after a genuine sign-in is a phishing gift — the address
 * bar showed our login page, so the user trusts whatever comes next. `//host` and `/\host` are
 * the classic ways a "path" turns into another site.
 */
export function safeNext(next: unknown): string {
  const s = typeof next === "string" ? next : "";
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\") || /[\r\n]/.test(s)) return "/";
  return s.slice(0, 2000);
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
