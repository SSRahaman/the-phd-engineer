import { fail, json, person, wrongQuery } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { disconnectClient, getClient } from "@/lib/auth/oauthServer";
import { hasScope } from "@/lib/auth/principal";

/** Disconnect an app: its tokens stop working. `?all=1` (admin) disconnects it for everyone. */
export async function DELETE(req: Request, ctx: { params: Promise<{ clientId: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const all = new URL(req.url).searchParams.get("all"), strange = wrongQuery(req, "all"); if (strange) return strange;
  if (all !== null && all !== "1") return fail("all takes 1, for everybody's access. Nothing was done.");
  const { clientId } = await ctx.params, everyone = all === "1";
  if (everyone && !hasScope(p, "admin")) return fail('forbidden — the access of other people needs the "admin" permission', 403);
  const revoked = await disconnectClient(clientId, everyone ? undefined : p.userId);
  const c = await getClient(clientId);
  if (!c && !revoked) return fail("There is no such app. Nothing was done.", 404);
  audit("oauth.disconnect", { actor: p.name, userId: p.userId, detail: `${c?.name ?? clientId} (${revoked} token(s))` });
  publish({ area: "access", action: "delete", projectId: null, entityId: clientId, by: p.name });
  return json({ ok: true, revoked });
}
