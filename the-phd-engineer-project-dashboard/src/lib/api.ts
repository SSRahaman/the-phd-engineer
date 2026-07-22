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

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { return {} as T; }
}
