import "server-only";
import { readText } from "@/lib/api";
import { MAX_PUBLIC_BODY } from "./policy";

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

/**
 * A request body that may be form-encoded (the OAuth default) or JSON → flat string fields.
 * >>> Read with the counting reader (lib/api.ts readText): at most 64 KB is read, whatever
 * Content-Length says or leaves out. These endpoints are open to anyone, so the route holds its own
 * limit instead of relying only on the proxy in front of it.
 * >>> RULE: null for a body that is broken or too large, and not the fields of an empty one. Who sends nothing asks for read and
 * write, so a program whose `{scope: "read"}` could not be read got a code for both (#card1797).
 */
export async function readParams(req: Request): Promise<Record<string, string> | null> {
  const out: Record<string, string> = {};
  const type = (req.headers.get("content-type") || "").toLowerCase();
  try {
    const text = await readText(req, MAX_PUBLIC_BODY);
    if (type.includes("application/json")) {
      const body = JSON.parse(text.trim() || "{}") as Record<string, unknown>;
      // A scope that is no text stays, as a word that nobody knows: left out, `["read"]` asked for everything (#card1797).
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string" || (k === "scope" && v != null)) out[k] = typeof v === "string" ? v : JSON.stringify(v);
    } else {
      for (const [k, v] of new URLSearchParams(text)) out[k] = v;
    }
  } catch { return null; }
  return out;
}
