import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { skillRoute } from "@/lib/skills/http";
import { setUsedSkill, usedSkills } from "@/lib/skills/used";

type Ctx = { params: Promise<{ id: string }> };

/** The skills Claude Code used in this project's sessions, and the names taken off that list. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!(await (await getStore()).getProjectInfo(id))) return fail("project not found", 404);
  return json(await usedSkills(id));
}

/** Take a skill off the list, or put it back. Body: { name, shown }. Answers the new lists. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  return skillRoute(async () => {
    const b = await readJson<{ name?: unknown; shown?: unknown }>(req);
    // The name itself is checked where it is stored (`setUsedSkill`), so no caller can skip it.
    if (typeof b.name !== "string" || typeof b.shown !== "boolean") return fail("name and shown (true or false) are required");
    if (!(await (await getStore()).getProjectInfo(id))) return fail("project not found", 404);
    return json(await setUsedSkill(id, b.name, b.shown));
  });
}
