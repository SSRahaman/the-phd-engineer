import { getStore } from "@/lib/store";
import { json, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Set (or clear) the project's logo. Body: { assetId } — null/"" clears it. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ assetId?: string | null }>(req);
  await (await getStore()).setProjectLogo(id, b.assetId || null);
  return json({ ok: true });
}
