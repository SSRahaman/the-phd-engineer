import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Edit a SOP step. Body: { text?, dirRef?, skillRef? } — a SOP is refined as the standard changes. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ text?: string; dirRef?: string | null; skillRef?: string | null }>(req);
  if (b.text !== undefined && !b.text.trim()) return fail("text cannot be empty");
  const step = await (await getStore()).updateSopStep(id, b);
  return step ? json(step) : fail("SOP step not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteSopStep(id);
  return json({ ok: true });
}
