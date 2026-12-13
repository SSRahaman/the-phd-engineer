import { getStore } from "@/lib/store";
import { json, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Delete a custom asset folder. System defaults (assets/icons/live-codebase/
 * mind-map) are permanent — `deleteFolder` no-ops them (checks the folder's path),
 * and the UI hides the delete control for them. So this stays a thin call.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteFolder(id);
  return json({ ok: true });
}
