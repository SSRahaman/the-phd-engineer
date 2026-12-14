import { fail, json, person } from "@/lib/api";
import { listConnectedClientsComplete } from "@/lib/auth/oauthServer";
import { hasScope } from "@/lib/auth/principal";

/**
 * Apps that were connected through the consent screen (MCP clients) and still hold a grant.
 * Every live grant is read; `complete: false` only past the listing bound in lib/auth/tokens.ts.
 */
export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  const all = new URL(req.url).searchParams.get("all") === "1";
  if (all && !hasScope(p, "admin")) return fail('forbidden — this needs the "admin" permission', 403);
  const { clients, complete } = await listConnectedClientsComplete(all ? { all: true } : { userId: p.userId });
  return json({ clients, complete });
}
