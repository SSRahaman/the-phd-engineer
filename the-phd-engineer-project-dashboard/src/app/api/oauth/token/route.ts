import { oauthJson, preflight, readParams } from "@/lib/auth/oauthHttp";
import { grantToken } from "@/lib/auth/oauthServer";

/** The token endpoint: authorization_code (+PKCE), refresh_token, device_code. Form-encoded or JSON. */
export const OPTIONS = preflight;

export async function POST(req: Request) {
  const params = await readParams(req);
  if (!params?.grant_type) return oauthJson({ error: "invalid_request", error_description: "grant_type is required" }, 400);
  const r = await grantToken(params);
  return oauthJson(r.body, r.status, r.status === 429 ? { "retry-after": String(r.retryAfter) } : {});
}
