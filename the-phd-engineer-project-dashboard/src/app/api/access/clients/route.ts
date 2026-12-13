import { caller, fail, json } from "@/lib/api";
import { listConnectedClients } from "@/lib/auth/oauthServer";
import { hasScope } from "@/lib/auth/principal";

/** Apps that were connected through the consent screen (MCP clients) and still hold a grant. */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const all = new URL(req.url).searchParams.get("all") === "1";
  if (all && !hasScope(p, "admin")) return fail('forbidden — this needs the "admin" permission', 403);
  return json({ clients: await listConnectedClients(all ? { all: true } : { userId: p.userId }) });
}
