import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Update an authored doc. Body: { title?, content? }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ title?: string; content?: string }>(req);
  const patch: { title?: string; content?: string } = {};
  if (b.title !== undefined) patch.title = b.title.slice(0, 200);
  if (b.content !== undefined) patch.content = b.content.slice(0, 100000);
  const doc = await (await getStore()).updateDoc(id, patch);
  return doc ? json(doc) : fail("doc not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteDoc(id);
  return json({ ok: true });
}
