import { join } from "node:path";
import { getStore } from "@/lib/store";
import { listAppTree } from "@/lib/appTree";
import { benchRoot } from "@/lib/projectPaths";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The directories + markdown docs of ONE app in this project's bench: `?app=<name>`.
 *
 * Powers the per-app surfaces that must follow the ACTIVE app rather than the project's own app —
 * the "Module / dir / section" picker when raising a task, and the Docs tab's codebase files.
 * Read-only. The app name is validated so it can never escape `<bench>/apps/`.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app") || "";
  if (!/^[a-z][a-z0-9_]*$/i.test(app)) return fail("a valid app name is required");
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const bench = benchRoot(p);
  if (!bench) return json({ app, dirs: [], docs: [] });
  return json({ app, ...(await listAppTree(join(bench, "apps", app))) });
}
