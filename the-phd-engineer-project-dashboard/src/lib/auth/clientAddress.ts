import { isIP } from "node:net";

/**
 * Which address a request came from, for the sign-in throttles and the audit trail.
 *
 * >>> WHY this is its own file: on Cloud Run the answer is the right-most `X-Forwarded-For` entry
 * (Google's front end appends the address it saw). On a machine of the owner's own the app sits
 * behind a proxy on the same machine, and some proxies put the visitor somewhere else: Cloudflare's
 * edge sets `CF-Connecting-IP`; Caddy can be told to set `X-Real-IP`. Measured in the Mac mini design
 * (docs/designs/macmini.md §3.2): behind cloudflared → Caddy every visitor reads as 127.0.0.1, so eight
 * wrong passwords from one visitor locked every other visitor out of that account too.
 *
 * >>> RULES (each pinned by test/clientIp.test.ts):
 *   1. A proxy's header is read only when `PHD_CLIENT_IP_HEADER` names it, and only a name on
 *      CLIENT_IP_HEADERS. Never `x-forwarded-for` (a client can write into it) and never a free name.
 *   2. Only when the request's TCP peer is this machine (loopback). Only the server knows the peer,
 *      through the body guard (server/bodyGuard.cjs `peer()`); without the guard (next dev, the
 *      tests) the header is ignored.
 *   3. Only when the header holds ONE address. Anything else falls back to rule 5.
 *   4. The header must be one the proxy OVERWRITES (setup pairs them: Cloudflare Tunnel →
 *      cf-connecting-ip, Caddy → x-real-ip with `header_up X-Real-IP {remote_host}`). A header the
 *      proxy passes through untouched can be written by the visitor.
 *   5. Otherwise, and whenever the setting is unset, exactly the old rule: right-most X-Forwarded-For.
 *
 * Nothing here imports "server-only" so the rules can be tested alone; only server code imports it.
 */

/** The headers a proxy on this machine may be trusted for. Each is set (not appended) by its proxy. */
export const CLIENT_IP_HEADERS: ReadonlySet<string> = new Set(["cf-connecting-ip", "true-client-ip", "x-real-ip"]);

export type ClientIpSource = "header" | "forwarded-for" | "none";

/** The setting, read and checked. `invalid` holds the name that was refused, for the self-check. */
export function clientIpHeaderSetting(): { header: string | null; invalid: string | null } {
  const raw = (process.env.PHD_CLIENT_IP_HEADER || "").trim().toLowerCase();
  if (!raw) return { header: null, invalid: null };
  return CLIENT_IP_HEADERS.has(raw) ? { header: raw, invalid: null } : { header: null, invalid: raw.slice(0, 64) };
}

/** 127.0.0.0/8, ::1, and an IPv4-mapped loopback (::ffff:127.x.y.z). */
export function isLoopback(addr: string | null | undefined): boolean {
  if (!addr) return false;
  const a = addr.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (a === "::1" || a === "0:0:0:0:0:0:0:1") return true;
  const v4 = a.startsWith("::ffff:") ? a.slice(7) : a;
  return isIP(v4) === 4 && v4.startsWith("127.");
}

/** One address, with or without the brackets a URL puts around IPv6. */
function oneAddress(value: string | null): string | null {
  const v = (value || "").trim();
  if (!v) return null;
  return isIP(v.replace(/^\[|\]$/g, "")) ? v.slice(0, 64) : null;
}

export function pickClientIp(headers: Headers, peer: string | null, trusted: string | null): { ip: string | null; via: ClientIpSource } {
  if (trusted && CLIENT_IP_HEADERS.has(trusted) && isLoopback(peer)) {
    const ip = oneAddress(headers.get(trusted));
    if (ip) return { ip, via: "header" };
  }
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return { ip: parts[parts.length - 1].slice(0, 64), via: "forwarded-for" };
  }
  return { ip: null, via: "none" };
}

const BODY_GUARD = Symbol.for("phd.bodyGuard");

/**
 * The TCP peer of the request being handled, or null when nobody can say (the guard is not loaded).
 * >>> WHY through the guard: Next hands a route a `Request` with no socket. The guard is the one
 * piece of code that sees each request's socket, and it keeps it per request (AsyncLocalStorage).
 */
export function connectionPeer(): string | null {
  const guard = (globalThis as unknown as Record<symbol, { peer?: () => string | null } | undefined>)[BODY_GUARD];
  try { return guard?.peer?.() ?? null; } catch { return null; }
}

/** The whole answer for one request: the address and where it came from. */
export function clientAddress(req: { headers: Headers }): { ip: string | null; via: ClientIpSource; peer: string | null } {
  const peer = connectionPeer();
  return { ...pickClientIp(req.headers, peer, clientIpHeaderSetting().header), peer };
}
