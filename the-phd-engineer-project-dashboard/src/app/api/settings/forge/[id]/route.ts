import { getStore } from "@/lib/store";
import { json, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Remove a credential from the vault (projects assigned to it fall back to unassigned). Admin only, like the rest of the vault. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req, "admin"); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteForgeCredential(id);
  return json({ ok: true });
}
