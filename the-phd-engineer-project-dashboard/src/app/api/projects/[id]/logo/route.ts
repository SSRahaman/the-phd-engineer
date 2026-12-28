import { getStore } from "@/lib/store";
import { json, fail, guard, notText, projectGone, readJson, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Set (or clear) the project's logo. Body: { assetId } — a picture of this project; null/"" clears it. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ assetId?: string | null }>(req, { assetId: 1 });
  const wrong = notText(b, "assetId") ?? tooLong("The id of the picture", b.assetId, 200); if (wrong) return wrong;
  // Left out it is a mistake, and the logo was gone (#card1797).
  if (b.assetId === undefined) return fail("assetId is missing: the id of a picture, or null to take the logo away. Nothing was saved.");
  const store = await getStore();
  if (b.assetId && (await store.getAsset(b.assetId))?.projectId !== id) return await projectGone(id) ?? fail("That picture is not in this project. Nothing was saved.", 404);
  const project = await store.setProjectLogo(id, b.assetId || null);
  return project ? json({ ok: true }) : fail("project not found", 404);
}
