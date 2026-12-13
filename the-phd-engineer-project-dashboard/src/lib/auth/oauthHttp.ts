import "server-only";

/**
 * Response helpers for the OAuth machine endpoints (`/api/oauth/*`, `/.well-known/*`).
 *
 * >>> WHY these answer with `Access-Control-Allow-Origin: *`: an MCP client running in a browser
 * (the MCP Inspector, a web IDE) calls them cross-origin. It is safe HERE and only here — these
 * endpoints never read a cookie; they act on what is in the request body (a code + PKCE verifier,
 * a refresh token, a device code), so there is no ambient authority for another site to borrow.
 * >>> RESTRICTION: never add `Access-Control-Allow-Credentials`, and never use these helpers on
 * a route that authenticates by cookie.
 */
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, mcp-protocol-version",
  "access-control-max-age": "86400",
};

export function oauthJson(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    // Token responses must never be stored by a cache (RFC 6749 §5.1).
    headers: { "content-type": "application/json", "cache-control": "no-store", pragma: "no-cache", ...CORS, ...extra },
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** A request body that may be form-encoded (the OAuth default) or JSON → flat string fields. */
export async function readParams(req: Request): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (Number(req.headers.get("content-length") || 0) > 64_000) return out;
  const type = (req.headers.get("content-type") || "").toLowerCase();
  try {
    if (type.includes("application/json")) {
      const body = (await req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string") out[k] = v;
    } else {
      for (const [k, v] of new URLSearchParams(await req.text())) out[k] = v;
    }
  } catch { /* an unreadable body is an empty one: the handler answers invalid_request */ }
  return out;
}
