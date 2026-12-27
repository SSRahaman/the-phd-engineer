import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveKey } from "../secret";

/**
 * The Principal — WHO is making this request — and the signed header that carries it from
 * `src/proxy.ts` (which authenticates every request once) to the route handlers.
 *
 * >>> WHY a signed header instead of each route re-authenticating: there are 150+ route files.
 * If "is this caller allowed?" lived in each of them, one forgotten line would be a public
 * endpoint. Instead the proxy refuses anything unauthenticated BEFORE a handler runs, and hands
 * the handler a principal it can trust.
 *
 * >>> RESTRICTION: a handler must NEVER read `x-phd-principal` directly — always `readPrincipal()`,
 * which verifies the HMAC and the expiry. The proxy deletes any client-supplied copy of the
 * header on every request, and the signature is the second lock: even if some future path let a
 * client header through, it could not be forged without `PHD_SECRET`.
 * >>> The value is short-lived (60 s): it only has to survive the hop from proxy to handler, so a
 * header captured from a log line is worthless a minute later.
 */

export type Scope = "read" | "write" | "admin";

export interface Principal {
  /** "user" = a signed-in browser session · "token" = an API key / device token / OAuth access token · "local" = the open local dashboard */
  kind: "user" | "token" | "local";
  userId: string | null;
  /** display name for logs and the activity feed */
  name: string;
  email: string | null;
  role: "owner" | "member" | null;
  /** already expanded — a principal with "admin" also lists "write" and "read" */
  scopes: Scope[];
  /** PUBLIC id of the token used (never its hash); null for a browser session */
  tokenId: string | null;
  /** the device a device-token belongs to; null otherwise */
  deviceId: string | null;
  /** what an OAuth token was issued under: the client gets a new token every hour, and this stays (tokens.ts) */
  family?: string | null;
  /** its computer is marked offline in Devices: known, with no scopes, so it may do nothing, and told why (`DEVICE_PAUSED`) */
  paused?: true;
}

export const PRINCIPAL_HEADER = "x-phd-principal";
const TTL_MS = 60_000;

/** admin ⊃ write ⊃ read. Accepts a loose list (as stored on a token) and returns the closed set. */
export function expandScopes(scopes: readonly string[]): Scope[] {
  const s = new Set(scopes);
  if (s.has("admin")) return ["read", "write", "admin"];
  if (s.has("write")) return ["read", "write"];
  if (s.has("read")) return ["read"];
  return [];
}

export function hasScope(p: Principal | null, need: Scope): boolean {
  return Boolean(p && p.scopes.includes(need));
}

/** One sign-in, as the key of what is remembered for it: the token (or what it was issued under), else the person, else the open local dashboard. */
export function signInKey(p: Principal): string {
  return p.family ? `family:${p.family}` : p.tokenId ? `token:${p.tokenId}` : p.userId ? `user:${p.userId}` : p.kind;
}

/** The principal of the OPEN local dashboard: the owner sitting at their own machine. */
export function localPrincipal(): Principal {
  return { kind: "local", userId: null, name: "you", email: null, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null };
}

function mac(payload: string): Buffer {
  return createHmac("sha256", deriveKey("principal")).update(payload).digest();
}

export function signPrincipal(p: Principal, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ p, exp: now + TTL_MS }), "utf8").toString("base64url");
  return `${payload}.${mac(payload).toString("base64url")}`;
}

/** The verified principal a proxy-authenticated request carries, or null (missing, forged, expired, malformed). */
export function readPrincipal(req: { headers: Headers }, now = Date.now()): Principal | null {
  const raw = req.headers.get(PRINCIPAL_HEADER);
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  let given: Buffer;
  try { given = Buffer.from(raw.slice(dot + 1), "base64url"); } catch { return null; }
  const want = mac(payload);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const { p, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { p: Principal; exp: number };
    if (typeof exp !== "number" || exp < now) return null;
    if (!p || (p.kind !== "user" && p.kind !== "token" && p.kind !== "local") || !Array.isArray(p.scopes)) return null;
    return p;
  } catch {
    return null;
  }
}
