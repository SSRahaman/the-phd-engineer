import { publicOrigin } from "@/lib/runtime";
import { oauthJson, preflight } from "@/lib/auth/oauthHttp";
import { OAUTH_SCOPES } from "@/lib/auth/oauthServer";

/**
 * RFC 9728 — "to call the MCP endpoint, get a token from THIS authorization server".
 * Answers at `/.well-known/oauth-protected-resource` and at the path-suffixed form
 * (`…/oauth-protected-resource/api/mcp`) — clients differ in which one they ask for.
 */
export const OPTIONS = preflight;

export async function GET(req: Request) {
  const origin = publicOrigin(req);
  return oauthJson({
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: OAUTH_SCOPES,
    resource_name: "The PhD Engineer",
  }, 200, { "cache-control": "public, max-age=300" });
}
