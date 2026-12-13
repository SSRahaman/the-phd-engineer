import { getStore } from "@/lib/store";
import { scanBench } from "@/lib/frappeScan";
import { benchRoot, appName } from "@/lib/projectPaths";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Native Frappe awareness for a project's BENCH — its apps (name/version/branch) and sites.
 * Read-only, on-disk (no `bench` CLI needed).
 *
 * >>> RULE: scan the BENCH, never the project's code folder. The bench is the parent of many
 * apps (where bench commands run + sites live); the project itself is one app inside it. Both
 * layouts resolve through `benchRoot` — see lib/projectPaths.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const bench = benchRoot(p);
  if (!bench) return fail(p.rootPath ? "this project has no bench folder set" : "this project has no folder set");
  return json({ ...(await scanBench(bench)), projectApp: appName(p) });
}
