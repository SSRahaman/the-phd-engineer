import "server-only";
import { verifyToken } from "./apiKeys";
import { authRequired, isHosted } from "./runtime";
import { hasScope, localPrincipal, readPrincipal, expandScopes, type Principal, type Scope } from "./auth/principal";

/**
 * Shared Route-Handler helpers.
 *
 * >>> RULE: the REST API is the ONE surface the `the-phd-engineer` skill + MCP
 * server talk to (local or hosted), so every mutating route authorises with
 * `guard()` and validates its body. Treat every request as untrusted / public.
 */

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/**
 * Authorise a request. Returns null if allowed, a 401/403 Response otherwise.
 *
 * TWO POSTURES, chosen by `authRequired()` (lib/runtime.ts):
 *
 * A. Sign-in required (hosted, or local with PHD_AUTH=required). `src/proxy.ts` has ALREADY
 *    authenticated the request — session cookie or `Authorization: Bearer` — and attached a signed
 *    principal. This function verifies that signature and checks the caller holds `need`
 *    (admin ⊃ write ⊃ read). It is the second lock, not the first: the proxy refuses an
 *    unauthenticated request before any handler runs.
 *
 * B. Open local dashboard (the original posture). Two ways in:
 *    1. The dashboard's OWN browser UI — a same-origin fetch — is trusted (the owner is sitting
 *       at the machine). This is what lets the owner mint the very first key with no
 *       chicken-and-egg.
 *    2. Any external caller (the CLI, the MCP server, another origin) must present a valid API
 *       key: `Authorization: Bearer <key>`.
 *
 * >>> RESTRICTION: same-origin trust exists ONLY in posture B. `Sec-Fetch-Site` is a header any
 * non-browser client can send, so it must never substitute for a signed-in user on a machine
 * other people can reach — which is exactly why hosted mode never consults it.
 */
export async function guard(req: Request, need: Scope = "write"): Promise<Response | null> {
  if (authRequired()) {
    const p = readPrincipal(req);
    if (!p) return fail("unauthorized — sign in, or send an access token as 'Authorization: Bearer <token>'", 401);
    if (!hasScope(p, need)) return json({ error: `forbidden — this needs the "${need}" permission`, code: "forbidden" }, 403);
    return null;
  }
  if (req.headers.get("sec-fetch-site") === "same-origin") return null;
  if (await verifyToken(req.headers.get("authorization"))) return null;
  return fail("unauthorized — create an API key in the dashboard (API keys page) and send it as 'Authorization: Bearer <key>'", 401);
}

/**
 * WHO is calling — for attribution ("moved by …"), per-user data and ownership checks.
 *
 * Sign-in required → the verified principal, or null when there is none (a handler that needs
 * one should have called `guard()` first). Open local dashboard → the local owner, or a token
 * principal when the caller presented an API key.
 */
export async function principalOf(req: Request): Promise<Principal | null> {
  if (authRequired()) return readPrincipal(req);
  if (req.headers.get("sec-fetch-site") !== "same-origin" && (await verifyToken(req.headers.get("authorization")))) {
    return { kind: "token", userId: null, name: "API key", email: null, role: null, scopes: expandScopes(["write"]), tokenId: null, deviceId: null };
  }
  return localPrincipal();
}

/**
 * Gate for a route that only works when the server runs ON the user's machine (it reads a project
 * folder, runs git / bench, lists ports, opens a native file dialog, reads ~/.claude).
 * Returns null in local mode; in hosted mode a 409 the UI and the CLI can branch on.
 *
 * >>> WHY 409 + a code instead of 404: the feature exists — it is just on the wrong side of the
 * network. The answer has to say where it DOES work (the device agent), or the user is left
 * staring at a button that "does nothing".
 */
export function localOnly(what: string): Response | null {
  if (!isHosted()) return null;
  return json({
    error: `${what} runs on your own machine, not on the hosted dashboard — use the device agent (the "phd" CLI) or open the dashboard locally.`,
    code: "local_only",
  }, 409);
}

/**
 * A request body that could not be read. THROWN, never returned as `{}` —
 *
 * >>> WHY: an unreadable body used to come back as an empty object, so a route would apply no
 * fields, answer 200, and the client would report success while the user's edit was discarded.
 * Silence is the worst possible answer to "did that save?". Routes let this escape; `withApi`
 * turns it into a 413/400 the client can actually branch on.
 */
export class BodyError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "BodyError"; }
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  // >>> Reject an oversized body BEFORE buffering it — a declared multi-hundred-MB payload would
  // otherwise be read fully into memory before any per-field slice() cap applies. 8 MB clears every
  // legitimate JSON body this API accepts (largest is feature-docs); anything larger is refused.
  if (Number(req.headers.get("content-length") || 0) > 8_000_000) {
    throw new BodyError(413, "body too large — the request was not saved (limit 8 MB)");
  }
  try { return (await req.json()) as T; } catch { throw new BodyError(400, "malformed JSON body — nothing was saved"); }
}
