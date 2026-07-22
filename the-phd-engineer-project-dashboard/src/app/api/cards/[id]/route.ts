import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Update a card OR move it (the drag-and-drop primitive).
 * Body for edit: { title?, body?, tags? }.
 * Body for move: { toColumnId, toPosition }.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ title?: string; body?: string; tags?: string[]; toColumnId?: string; toPosition?: number }>(req);
  if (b.toColumnId !== undefined) {
    await store.moveCard(id, b.toColumnId, Number(b.toPosition) || 0);
    return json({ ok: true });
  }
  const patch: { title?: string; body?: string | null; tags?: string[] } = {};
  if (b.title !== undefined) patch.title = b.title.slice(0, 300);
  if (b.body !== undefined) patch.body = b.body;
  if (Array.isArray(b.tags)) patch.tags = b.tags.slice(0, 20).map((t) => String(t).slice(0, 60));
  const card = await store.updateCard(id, patch);
  return card ? json(card) : fail("card not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteCard(id);
  return json({ ok: true });
}
