import { publicOrigin } from "@/lib/runtime";
import { oauthJson, preflight } from "@/lib/auth/oauthHttp";
import { OAUTH_SCOPES } from "@/lib/auth/oauthServer";

/** RFC 8414 — where every OAuth endpoint of this server is. An MCP client reads this first. */
export const OPTIONS = preflight;

export async function GET(req: Request) {
  const origin = publicOrigin(req);
  return oauthJson({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    device_authorization_endpoint: `${origin}/api/oauth/device/code`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: OAUTH_SCOPES,
  }, 200, { "cache-control": "public, max-age=300" });
}
