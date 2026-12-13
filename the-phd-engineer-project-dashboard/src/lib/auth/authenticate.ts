import "server-only";
import { verifyToken } from "../apiKeys";
import { expandScopes, type Principal } from "./principal";

/**
 * Turn a raw request into a Principal — the ONE function `src/proxy.ts` calls to decide who is
 * asking. Two credentials are understood: the `phd_session` browser cookie and
 * `Authorization: Bearer <token>`.
 *
 * >>> RULE: this function only answers "who is this?". It never decides whether they may do the
 * thing (the proxy checks scope + CSRF) and it never throws for a bad credential — an unknown,
 * expired or revoked credential is simply `null`.
 * >>> `via` matters: a cookie rides along automatically with a cross-site form post, a bearer
 * token does not — so only cookie-authenticated writes need the CSRF origin check.
 */

export interface Authenticated {
  principal: Principal;
  via: "cookie" | "bearer";
}

export const SESSION_COOKIE = "phd_session";

export async function authenticateRequest(req: Request): Promise<Authenticated | null> {
  const bearer = req.headers.get("authorization");
  if (bearer && /^Bearer\s+\S/i.test(bearer)) {
    // Legacy API keys (the `api_keys` table) predate users and scopes: they act for the workspace
    // with read + write, never admin.
    if (await verifyToken(bearer)) {
      return {
        via: "bearer",
        principal: { kind: "token", userId: null, name: "API key", email: null, role: null, scopes: expandScopes(["write"]), tokenId: null, deviceId: null },
      };
    }
    return null;
  }
  return null;
}
