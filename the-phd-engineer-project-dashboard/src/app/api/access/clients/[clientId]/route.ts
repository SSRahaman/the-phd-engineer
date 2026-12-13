import { json, person } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { disconnectClient, getClient } from "@/lib/auth/oauthServer";
import { hasScope } from "@/lib/auth/principal";

/** Disconnect an app: its tokens stop working. `?all=1` (admin) disconnects it for everyone. */
export async function DELETE(req: Request, ctx: { params: Promise<{ clientId: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const { clientId } = await ctx.params;
  const everyone = new URL(req.url).searchParams.get("all") === "1" && hasScope(p, "admin");
  const revoked = await disconnectClient(clientId, everyone ? undefined : p.userId);
  const c = await getClient(clientId);
  audit("oauth.disconnect", { actor: p.name, userId: p.userId, detail: `${c?.name ?? clientId} (${revoked} token(s))` });
  publish({ area: "access", action: "delete", projectId: null, entityId: clientId, by: p.name });
  return json({ ok: true, revoked });
}
