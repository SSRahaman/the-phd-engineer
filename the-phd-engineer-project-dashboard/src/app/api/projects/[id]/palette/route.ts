import { getStore } from "@/lib/store";
import { json, fail, guard, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** Replace a project's colour palette. Body: { palette: [{name, color}] }. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ palette?: { name?: string; color?: string }[] }>(req);
  if (!Array.isArray(b.palette)) return fail("palette must be an array of { name, color }");
  const palette = b.palette
    .filter((c) => c && HEX.test(String(c.color)))
    .slice(0, 40)
    .map((c) => ({ name: String(c.name || "").slice(0, 40), color: String(c.color) }));
  const project = await (await getStore()).setProjectPalette(id, palette);
  return project ? json({ ok: true, palette }) : fail("project not found", 404);
}
