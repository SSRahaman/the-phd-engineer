import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, notText, withBody } from "@/lib/api";
import { isStaleDoc } from "@/lib/store/rows";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Edit a SOP step. Body: { text?, textWas?, dirRef?, skillRef? } — a SOP is refined as the standard changes.
 * `textWas` is the text the edit started from: 409, and nothing saved, when it is another one by now.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ text?: string; textWas?: string; dirRef?: string | null; skillRef?: string | null }>(req);
  const wrong = notText(b, "dirRef", "skillRef"); if (wrong) return wrong;
  if (b.text !== undefined && (typeof b.text !== "string" || !b.text.trim())) return fail("text cannot be empty");
  try {
    const step = await (await getStore()).updateSopStep(id, b, typeof b.textWas === "string" ? b.textWas : undefined);
    return step ? json(step) : fail("SOP step not found", 404);
  } catch (e) {
    if (isStaleDoc(e)) return fail("This step has changed. Keep your text and open the latest version.", 409);
    throw e;
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteSopStep(id, doneBy(req));
  return json({ ok: true });
}
