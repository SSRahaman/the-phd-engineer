import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { sanitizeHtml } from "@/lib/sanitize";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Update a card OR move it (the drag-and-drop primitive).
 * Body for edit: { title?, body?, tags? }.
 * Body for move: { toColumnId, toPosition, note? } — a cross-column move records
 * a history entry carrying `note` (the purpose/remarks) and who moved it.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ title?: string; body?: string; tags?: string[]; toColumnId?: string; toPosition?: number; note?: string }>(req);
  if (b.toColumnId !== undefined) {
    const by = req.headers.get("authorization") ? "ai" : "you";
    const note = b.note ? sanitizeHtml(b.note).slice(0, 40000) : null;
    await store.moveCard(id, b.toColumnId, Number(b.toPosition) || 0, { note, by });
    return json({ ok: true });
  }
  const patch: { title?: string; body?: string | null; tags?: string[] } = {};
  if (b.title !== undefined) patch.title = b.title.slice(0, 300);
  if (b.body !== undefined) patch.body = b.body ? sanitizeHtml(b.body).slice(0, 40000) : null;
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
