import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["planned", "in_progress", "done"] as const;

/** Set a roadmap item's status. Body: { status }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ status?: string }>(req);
  if (!STATUS.includes(b.status as typeof STATUS[number])) return fail("status must be planned, in_progress, or done");
  await (await getStore()).setRoadmapStatus(id, b.status as typeof STATUS[number]);
  return json({ ok: true });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteRoadmapItem(id);
  return json({ ok: true });
}
