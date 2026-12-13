import "server-only";
import { authRequired } from "./runtime";
import { bearerOf, principalForToken } from "./auth/authenticate";
import { hasScope, localPrincipal, readPrincipal, type Principal, type Scope } from "./auth/principal";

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
  if (req.headers.get("sec-fetch-site") === "same-origin" && !req.headers.get("authorization")) return null;
  const raw = bearerOf(req.headers.get("authorization"));
  const p = raw ? await principalForToken(raw) : null;
  if (!p) return fail("unauthorized — run `phd login`, or create a token in the dashboard (Access) and send it as 'Authorization: Bearer <token>'", 401);
  if (!hasScope(p, need)) return json({ error: `forbidden — this needs the "${need}" permission`, code: "forbidden" }, 403);
  return null;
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
  const raw = bearerOf(req.headers.get("authorization"));
  if (raw) return principalForToken(raw);
  return req.headers.get("sec-fetch-site") === "same-origin" ? localPrincipal() : null;
}

/**
 * Authorise AND identify in one call — for handlers that need to know who is asking.
 * Returns the principal, or the Response to send back.
 */
export async function caller(req: Request, need: Scope = "write"): Promise<Principal | Response> {
  const denied = await guard(req, need);
  if (denied) return denied;
  const p = await principalOf(req);
  return p ?? fail("unauthorized", 401);
}

/**
 * For the Access portal: the caller must be a PERSON at the dashboard, never a token.
 *
 * >>> RULE: tokens cannot mint tokens, approve a device, grant an OAuth consent, or change who
 * has access. If a leaked API key could create another key, revoking the leaked one would not end
 * the incident. Every `/api/access/*` mutation goes through this.
 */
export async function person(req: Request, need: Scope = "write"): Promise<Principal | Response> {
  const p = await caller(req, need);
  if (p instanceof Response) return p;
  if (p.kind === "token") return json({ error: "this needs a person signed in at the dashboard — a token cannot manage access", code: "person_required" }, 403);
  return p;
}

/**
 * Who is acting, in the two-word vocabulary the history uses: "ai" for anything that presents a
 * token (Claude over MCP, the CLI, a hook) and "you" for a person signed in at the dashboard.
 * >>> A card's history and the human→AI feedback channel both key on this, so it must be derived
 * from HOW the request authenticated, never taken from the request body.
 */
export function actorOf(req: Request): "ai" | "you" {
  if (authRequired()) return readPrincipal(req)?.kind === "token" ? "ai" : "you";
  return req.headers.get("authorization") ? "ai" : "you";
}

export class BodyError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "BodyError"; }
}

export async function readJson<T = Record<string, unknown>>(req: Request, max = 8_000_000): Promise<T> {
  // >>> Reject an oversized body BEFORE buffering it — a declared multi-hundred-MB payload would
  // otherwise be read fully into memory before any per-field slice() cap applies. 8 MB clears every
  // ordinary JSON body this API accepts; the transcript sync passes its own, larger limit.
  if (Number(req.headers.get("content-length") || 0) > max) {
    throw new BodyError(413, `body too large — the request was not saved (limit ${Math.round(max / 1e6)} MB)`);
  }
  try { return (await req.json()) as T; } catch { throw new BodyError(400, "malformed JSON body — nothing was saved"); }
}

/** Run a handler body; a refused request body becomes its proper 4xx instead of a 500. */
export async function withBody(fn: () => Promise<Response>): Promise<Response> {
  try { return await fn(); } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
