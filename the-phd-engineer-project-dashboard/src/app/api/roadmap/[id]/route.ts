import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["planned", "in_progress", "done"] as const;

/** Set a roadmap item's status. Body: { status }. */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ status?: string }>(req);
  if (!STATUS.includes(b.status as typeof STATUS[number])) return fail("status must be planned, in_progress, or done");
  const item = await (await getStore()).setRoadmapStatus(id, b.status as typeof STATUS[number]);
  return item ? json({ ok: true }) : fail("roadmap item not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteRoadmapItem(id, doneBy(req));
  return json({ ok: true });
}
