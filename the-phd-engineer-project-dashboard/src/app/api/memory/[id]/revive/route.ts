import { getStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Revive a soft-deleted memory note — the other half of `DELETE /api/memory/{id}`.
 * >>> WHY: memory is the durable "why" the next session inherits; a note removed by
 * mistake (or that turns out to still matter) must be recoverable, so deletes are soft
 * and this clears the tombstone. Same guard as delete — it's a write.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const entry = await (await getStore()).reviveMemory(id);
  return entry ? json({ ok: true }) : fail("memory entry not found", 404);
}
