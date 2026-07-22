import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["open", "closed", "resolved"] as const;

/** Set a task/issue status. Body: { status: 'open'|'closed'|'resolved' }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ status?: string }>(req);
  if (!STATUS.includes(b.status as typeof STATUS[number])) return fail("status must be open, closed, or resolved");
  const it = await (await getStore()).setProjectItemStatus(id, b.status as typeof STATUS[number]);
  return it ? json(it) : fail("item not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteProjectItem(id);
  return json({ ok: true });
}
