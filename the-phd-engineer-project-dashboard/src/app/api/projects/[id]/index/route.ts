import { getStore } from "@/lib/store";
import { startIndex, getJob } from "@/lib/indexJob";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Start indexing (the automation): walk rootPath → size, tech, dir tree, feature↔
 * dir map, AND parse imports into a compact feature-level dependency graph +
 * mind-map. NON-BLOCKING — returns a job immediately; poll GET for progress.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const project = await (await getStore()).getProject(id);
  if (!project) return fail("project not found", 404);
  if (!project.rootPath) return fail("set the project's root path first — there's nothing to index", 400);
  return json(startIndex(id), 202);
}

/** Poll the current/last index job for this project. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const job = getJob(id);
  return json(job ?? { status: "idle" });
}
