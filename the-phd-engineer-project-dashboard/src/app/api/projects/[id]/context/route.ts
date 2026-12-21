import { projectContext } from "@/lib/projectContext";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Everything an AI needs to start work on a project, in ONE call: the project, its SOP, memory,
 * recent log, roadmap, boards (complete), open work, connected projects, and what the devices
 * last reported about the code (git, Frappe apps, Rust workspace). `?app=` scopes the per-app
 * parts to one app of a Frappe bench.
 *
 * >>> `openWork` is the cards that are not in a board's last lane — the only definition of "open"
 * (`lib/boardLanes`). There is no separate task or bug list: a card says which it is with `kind`.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const data = await projectContext(id,app);
  return data ? json(data) : fail("project not found",404);
}
