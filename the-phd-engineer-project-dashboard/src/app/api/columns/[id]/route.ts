import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Rename a column. Body: { title }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const body = await readJson<{ title?: string }>(req);
  if (!body.title) return fail("title is required");
  const lane = await (await getStore()).renameColumn(id, body.title.slice(0, 120));
  return lane ? json({ ok: true }) : fail("lane not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteColumn(id, doneBy(req));
  return json({ ok: true });
}
