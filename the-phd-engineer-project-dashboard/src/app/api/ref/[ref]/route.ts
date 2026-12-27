import { getStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";
import { servedProject } from "@/lib/projectIndex";

type Ctx = { params: Promise<{ ref: string }> };

/**
 * Resolve a human-friendly ref (#proj7 / #task34 / #bug34) to its entity.
 * >>> RESTRICTION: a project is answered as `GET /api/projects/{id}` answers it, never as the stored row. The row names the
 * accounts of the vault, the ones of single apps too, and an address saved long ago can hold a key.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { ref } = await ctx.params;
  const hit = await (await getStore()).resolveRef(decodeURIComponent(ref));
  if (!hit) return fail(`no entity with ref #${ref.replace(/^#/, "")}`, 404);
  return json(hit.type === "project" ? { ...hit, entity: servedProject(hit.entity, !(await guard(req, "admin"))) } : hit);
}
