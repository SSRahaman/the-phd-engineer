import { projectContext } from "@/lib/projectContext";
import { json, fail } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Everything an AI needs to start work on a project, in ONE call: the project, its SOP, memory,
 * recent log, roadmap, boards (complete), open work, connected projects, and what the devices
 * last reported about the code (git, Frappe apps, Rust workspace). `?app=` scopes the per-app
 * parts to one app of a Frappe bench. `?list=1` leaves the cards' descriptions out, as for one board,
 * and what only the project's own page shows: the file tree, the code graph and the documentation index.
 *
 * >>> `openWork` excludes UAT and finished cards — the only definition of "open"
 * (`lib/boardLanes`). There is no separate task or bug list: a card says which it is with `kind`.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const asked = new URL(req.url).searchParams, app = asked.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const data = await projectContext(id, app, { list: asked.get("list") === "1", reader: readPrincipal(req) });
  return data ? json(data) : fail("project not found",404);
}
