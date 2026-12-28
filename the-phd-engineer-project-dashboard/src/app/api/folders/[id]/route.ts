import { getStore } from "@/lib/store";
import { fail, json, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Delete a custom asset folder. System defaults (assets/icons/live-codebase)
 * are permanent: the store keeps them, the answer says so, and the UI hides the delete control for them.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const done = await (await getStore()).deleteFolder(id);
  if (done === "none") return fail("There is no such folder. Nothing was deleted.", 404);
  if (done === "stays") return fail("Every project has this folder, so it stays. Nothing was deleted.");
  return json({ ok: true });
}
