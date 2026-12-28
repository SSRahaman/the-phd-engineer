import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Set (or clear) the project's logo. Body: { assetId } — null/"" clears it. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ assetId?: string | null }>(req, { assetId: 1 });
  const wrong = notText(b, "assetId") ?? tooLong("The id of the picture", b.assetId, 200); if (wrong) return wrong;
  const project = await (await getStore()).setProjectLogo(id, b.assetId || null);
  return project ? json({ ok: true }) : fail("project not found", 404);
}
