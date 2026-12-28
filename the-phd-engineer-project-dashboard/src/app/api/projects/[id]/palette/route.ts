import { getStore } from "@/lib/store";
import type { PaletteColor } from "@/lib/store/types";
import { json, fail, guard, readJson, tooLong, tooMany, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/**
 * Replace a project's colour palette. Body: { palette: [{name, color}] }.
 * >>> RULE: what cannot be kept is refused. A colour like "blue" was left out and the answer was "ok", so a palette of
 * such colours emptied the one that was there (#card1797).
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ palette?: ({ name?: unknown; color?: unknown } | null)[] }>(req, { palette: 1 });
  if (!Array.isArray(b.palette)) return fail("palette must be an array of { name, color }");
  const many = tooMany("colours", b.palette.length, 40); if (many) return many;
  const palette: PaletteColor[] = [];
  for (const [i, c] of b.palette.entries()) {
    const { name = "", color } = c ?? {};
    if (typeof color !== "string" || !HEX.test(color)) return fail(`Colour ${i + 1} is not written like #2f6fed. Nothing was saved.`);
    if (name !== null && typeof name !== "string") return fail(`The name of colour ${i + 1} must be a text. Nothing was saved.`);
    const long = tooLong(`The name of colour ${i + 1}`, name, 40); if (long) return long;
    palette.push({ name: name ?? "", color });
  }
  const project = await (await getStore()).setProjectPalette(id, palette);
  return project ? json({ ok: true, palette }) : fail("project not found", 404);
}
