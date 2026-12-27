import "server-only";
import { DEVICE_PAUSES } from "../store/collections";
import { getStore, getDocStore } from "../store";
import { sha256hex } from "./crypto";
import { getCredential, putCredential, type CachedCredential } from "./credentialCache";
import { readCookie } from "./http";
import { DEVICE_HEADER, DEVICE_ID } from "./policy";
import { expandScopes, type Principal } from "./principal";
import { SESSION_COOKIE, findSession, touchSession } from "./sessions";
import { capScopes, findTokenByRaw, scopesOf, tokenUsable, touchToken } from "./tokens";
import { getUser, scopesForRole } from "./users";

/**
 * Turn a raw request into a Principal — the ONE function that answers "who is asking?".
 * `src/proxy.ts` calls it for every request when sign-in is required; `lib/api.ts` calls the
 * bearer half for the open local dashboard.
 *
 * Two credentials are understood: `Authorization: Bearer <token>` and the `phd_session` cookie.
 *
 * >>> RULE: this function only answers "who is this?". It never decides whether they may do the
 * thing (the proxy checks scope + CSRF) and it never throws for a bad credential — an unknown,
 * expired or revoked credential is simply `null`. A computer marked offline is known: `paused`.
 * >>> RULE: when a bearer token is present the cookie is IGNORED, even if the token is bad. A
 * request must not quietly fall back from "the credential I presented" to "whatever my browser
 * happens to hold" — that would let a script with a wrong token act as the signed-in person.
 * >>> `via` matters: a cookie rides along automatically with a cross-site form post, a bearer
 * token does not — so only cookie-authenticated writes need the CSRF origin check.
 */

export interface Authenticated {
  principal: Principal;
  via: "cookie" | "bearer";
}

export { SESSION_COOKIE };

/** How often "last used" is written for one credential. Every request would be a write per read. */
const TOUCH_EVERY_MS = 10 * 60_000;

export function bearerOf(header: string | null): string | null {
  const m = header ? /^Bearer\s+(\S+)\s*$/i.exec(header) : null;
  return m ? m[1] : null;
}

function touch(entry: CachedCredential, fn: (docId: string) => Promise<unknown>): void {
  const now = Date.now();
  if (!entry.docId || now - entry.touchedAt < TOUCH_EVERY_MS) return;
  entry.touchedAt = now;
  fn(entry.docId).catch(() => { /* a missed "last used" stamp is not worth failing a request */ });
}

/**
 * Who a raw bearer token is, or null. Cached for 30 s (see credentialCache.ts).
 *
 * >>> WHY a paused computer is not null: answered like a stranger, `phd` told its owner to sign in again,
 * and only Resume in Devices helps (#card1433). It has no scopes, so whoever checks them refuses it.
 * >>> RULE: a caller that asks only "is it somebody?" must look at `paused` too.
 *
 * @param from the computer the request names (DEVICE_HEADER). An access key does not say on which one it is used.
 */
export async function principalForToken(raw: string, from: string | null = null): Promise<Principal | null> {
  const p = await tokenIdentity(raw);
  const computer = p?.deviceId ?? (from && DEVICE_ID.test(from) ? from : null);
  // Check after the credential cache, on every instance. A dashboard pause is reversible.
  if (p && computer && await (await getDocStore()).get(DEVICE_PAUSES, computer)) return { ...p, scopes: [], paused: true };
  return p;
}

async function tokenIdentity(raw: string): Promise<Principal | null> {
  const id = sha256hex(raw);
  const key = `t:${id}`;
  const hit = getCredential(key);
  if (hit) {
    if (hit.principal) touch(hit, touchToken);
    return hit.principal;
  }

  const t = await findTokenByRaw(raw);
  if (t) {
    // A refresh token buys a new access token at /api/oauth/token and nothing else.
    if (t.kind === "oauth_refresh" || !tokenUsable(t)) { putCredential(key, null, null); return null; }
    /*
      >>> RULE: only a DEVICE token (minted by `phd login`, one per machine) speaks as one machine.
      An API key from the Access page — or PHD_TOKEN on a CI box or a cloud dev box — is the
      person's own key and is routinely used on several machines; it is bound to the first
      device it registered only for display (the token list, and "remove this device" revoking
      it). Carrying that binding here made the same key fail on every machine but the first.
    */
    const deviceId = t.kind === "device" ? t.deviceId : null;
    let principal: Principal;
    if (t.userId) {
      const u = await getUser(t.userId);
      if (!u || u.disabled) { putCredential(key, null, null); return null; }
      principal = { kind: "token", userId: u.id, name: t.name, email: u.email, role: u.role, scopes: capScopes(scopesOf(t), scopesForRole(u.role)), tokenId: t.tid, deviceId, family: t.family };
    } else {
      principal = { kind: "token", userId: null, name: t.name, email: null, role: null, scopes: scopesOf(t), tokenId: t.tid, deviceId, family: t.family };
    }
    touch(putCredential(key, principal, t.id), touchToken);
    return principal;
  }

  // Keys minted by the old local dashboard (the `api_keys` table, brought over by the import):
  // they predate users and scopes, so they act for the workspace with read + write, never admin.
  if (/^phd_[0-9a-f]{48}$/.test(raw)) {
    const store = await getStore();
    const legacy = await store.findApiKeyByHash(id);
    if (legacy) {
      store.touchApiKey(legacy.id).catch(() => {});
      const principal: Principal = { kind: "token", userId: null, name: legacy.name || "API token", email: null, role: null, scopes: expandScopes(["write"]), tokenId: `legacy_${legacy.id}`, deviceId: null };
      putCredential(key, principal, null);
      return principal;
    }
  }
  putCredential(key, null, null);
  return null;
}

/** Who a session cookie value is, or null. */
export async function principalForSession(cookieValue: string): Promise<{ principal: Principal; sessionId: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(cookieValue)) return null;
  const id = sha256hex(cookieValue);
  const key = `s:${id}`;
  const hit = getCredential(key);
  if (hit) {
    if (!hit.principal) return null;
    touch(hit, touchSession);
    return { principal: hit.principal, sessionId: id };
  }
  const s = await findSession(cookieValue);
  const u = s ? await getUser(s.userId) : null;
  if (!s || !u || u.disabled) { putCredential(key, null, null); return null; }
  const principal: Principal = { kind: "user", userId: u.id, name: u.name, email: u.email, role: u.role, scopes: scopesForRole(u.role), tokenId: null, deviceId: null };
  touch(putCredential(key, principal, s.id), touchSession);
  return { principal, sessionId: id };
}

export async function authenticateRequest(req: Request): Promise<Authenticated | null> {
  const header = req.headers.get("authorization");
  if (header) {
    const raw = bearerOf(header);
    const principal = raw ? await principalForToken(raw, req.headers.get(DEVICE_HEADER)) : null;
    return principal ? { via: "bearer", principal } : null;
  }
  const cookie = readCookie(req, SESSION_COOKIE);
  if (cookie) {
    const found = await principalForSession(cookie);
    return found ? { via: "cookie", principal: found.principal } : null;
  }
  return null;
}

/** The session document id behind this request's cookie (to "sign out everywhere else" without ending this one). */
export function currentSessionId(req: { headers: Headers }): string | null {
  const cookie = readCookie(req, SESSION_COOKIE);
  return cookie ? sha256hex(cookie) : null;
}
