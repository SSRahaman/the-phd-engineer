import { fail, json, person } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { deleteInvite } from "@/lib/auth/invites";

/**
 * Withdraw an invitation (its link stops working).
 * >>> RULE: one that is not there is 404. The address was wrong, the answer was "ok", and the link still let somebody in (#card1797).
 */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  if (!/^[0-9a-f]{40}$/.test(id) || !await deleteInvite(id)) return fail("This invitation is not there any more. It was used or revoked. Nothing was deleted.", 404);
  audit("invite.delete", { actor: p.name, userId: p.userId });
  publish({ area: "access", action: "delete", projectId: null, entityId: id, by: p.name });
  return json({ ok: true });
}
