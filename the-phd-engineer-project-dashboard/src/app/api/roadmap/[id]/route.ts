import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, notOneOf, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["planned", "in_progress", "done"] as const;

/** Set a roadmap item's status. Body: { status }. */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ status?: string; title?: unknown; detail?: unknown }>(req, { status: 1, title: 1, detail: 1 });
  if (b.title !== undefined || b.detail !== undefined) return fail("Only the status of an item can be changed. Delete it and add it again with other words. Nothing was saved.");
  const wrong = notOneOf("status", b.status ?? null, STATUS); if (wrong) return wrong;
  const item = await (await getStore()).setRoadmapStatus(id, b.status as typeof STATUS[number]);
  return item ? json({ ok: true }) : fail("roadmap item not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteRoadmapItem(id, doneBy(req)))) return fail("There is no such roadmap item. Nothing was deleted.", 404);
  return json({ ok: true });
}
