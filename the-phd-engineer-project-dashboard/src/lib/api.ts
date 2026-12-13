import "server-only";
import { verifyToken } from "./apiKeys";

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
 * Authorise a mutating request. Returns null if allowed, a 401 Response otherwise.
 *
 * Two ways in:
 *  1. The dashboard's OWN browser UI — a same-origin fetch — is trusted (the owner
 *     is sitting at the machine). This is what lets the owner mint the very first
 *     key with no chicken-and-egg.
 *  2. Any external caller (the CLI, the MCP server, another origin) must present a
 *     valid API key: `Authorization: Bearer <key>`.
 *
 * >>> RESTRICTION: same-origin trust is the LOCAL-first posture. A hosted /
 * multi-user deployment must enable real sessions (the later auth pass) so a
 * spoofed `Sec-Fetch-Site` header can never substitute for a signed-in owner.
 */
export async function guard(req: Request): Promise<Response | null> {
  if (req.headers.get("sec-fetch-site") === "same-origin") return null;
  if (await verifyToken(req.headers.get("authorization"))) return null;
  return fail("unauthorized — create an API key in the dashboard (API keys page) and send it as 'Authorization: Bearer <key>'", 401);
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
