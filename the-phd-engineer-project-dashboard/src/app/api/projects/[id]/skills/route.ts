import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { promptSkills } from "@/lib/promptTemplate";
import { skillRoute } from "@/lib/skills/http";
import { leftOut, promptSkillNames } from "@/lib/skills/refs";
import { setUsedSkill, usedSkills } from "@/lib/skills/used";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The skills Claude Code used in this project's sessions, and the names taken off that list. `leftOut` says why the prompt
 * does not name a skill. A skill that a prompt's own text names takes a place too, which only its reader knows (`UsedSkillsPanel`).
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const project = await (await getStore()).getProjectInfo(id);
  if (!project) return fail("project not found", 404);
  const lists = await usedSkills(id), known = await promptSkills(project, Promise.resolve(lists)), named = promptSkillNames("", known);
  return json({ ...lists, skills: lists.skills.map((s) => ({ ...s, leftOut: leftOut(s.name, named, known.published) ?? undefined })) });
}

/** Take a skill off the list, or put it back. Body: { name, shown }. Answers the new lists. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  return skillRoute(async () => {
    const b = await readJson<{ name?: unknown; shown?: unknown }>(req, { name: 1, shown: 1 });
    // The name itself is checked where it is stored (`setUsedSkill`), so no caller can skip it.
    if (typeof b.name !== "string" || typeof b.shown !== "boolean") return fail("name and shown (true or false) are required");
    if (!(await (await getStore()).getProjectInfo(id))) return fail("project not found", 404);
    return json(await setUsedSkill(id, b.name, b.shown));
  });
}
