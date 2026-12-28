import { fail, json, person, wrongQuery } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { hasScope } from "@/lib/auth/principal";
import { endSessionBySid } from "@/lib/auth/sessions";
import { getUser } from "@/lib/auth/users";

/**
 * Sign one browser out: one of yours, or with `?user=<id>` one of that person's (admin).
 * >>> RULE: the session is looked up by the OWNER's id and its public id together, so a member who
 * knows someone else's public id still finds nothing (404), and `?user=` needs admin (403).
 */
export async function DELETE(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const strange = wrongQuery(req, "user"); if (strange) return strange;
  const { sid } = await ctx.params;
  if (!p.userId) return fail("no such session", 404);
  const asked = new URL(req.url).searchParams.get("user");
  if (!asked || asked === p.userId) {
    if (!(await endSessionBySid(p.userId, sid))) return fail("no such session", 404);
    publish({ area: "access", action: "delete", projectId: null, entityId: null, by: p.name });
    return json({ ok: true });
  }
  if (!hasScope(p, "admin")) return fail('forbidden — another person\'s sessions need the "admin" permission', 403);
  const u = await getUser(asked);
  if (!u || !(await endSessionBySid(u.id, sid))) return fail("no such session", 404);
  audit("session.end", { actor: p.name, userId: p.userId, detail: `one browser of ${u.email}` });
  publish({ area: "access", action: "delete", projectId: null, entityId: u.id, by: p.name });
  return json({ ok: true });
}
