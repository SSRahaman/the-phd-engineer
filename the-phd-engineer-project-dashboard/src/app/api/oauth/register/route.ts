import { countAttempt, retryAfter } from "@/lib/auth/audit";
import { clientIp } from "@/lib/auth/http";
import { oauthJson, preflight } from "@/lib/auth/oauthHttp";
import { registerClient } from "@/lib/auth/oauthServer";

/**
 * Dynamic client registration (RFC 7591). Open by design — an MCP client registers itself before
 * anyone has signed in — so it is throttled, and a registered client can do nothing until a
 * person approves it on the consent screen.
 */
const WINDOW = 3600;

export const OPTIONS = preflight;

export async function POST(req: Request) {
  const ip = clientIp(req);
  const key = `dcr:${ip ?? "?"}`;
  // Counted first, then compared: the increment is atomic, so a parallel burst cannot all pass a read-only check.
  if ((await countAttempt(key, WINDOW)) > 30) return oauthJson({ error: "slow_down", error_description: "too many registrations from this address" }, 429, { "retry-after": String(retryAfter(WINDOW)) });
  if (Number(req.headers.get("content-length") || 0) > 64_000) return oauthJson({ error: "invalid_client_metadata", error_description: "body too large" }, 400);
  let body: Record<string, unknown>;
  try { body = (await req.json()) as Record<string, unknown>; } catch { return oauthJson({ error: "invalid_client_metadata", error_description: "the body must be JSON" }, 400); }
  const method = body?.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") return oauthJson({ error: "invalid_client_metadata", error_description: "only public clients (token_endpoint_auth_method: none) are supported" }, 400);
  const r = await registerClient({ name: body?.client_name, redirectUris: body?.redirect_uris, ip });
  if ("error" in r) return oauthJson({ error: r.error, error_description: r.description }, 400);
  return oauthJson({
    client_id: r.client.id,
    client_id_issued_at: Math.floor(Date.parse(r.client.createdAt) / 1000),
    client_name: r.client.name,
    redirect_uris: r.client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, 201);
}
