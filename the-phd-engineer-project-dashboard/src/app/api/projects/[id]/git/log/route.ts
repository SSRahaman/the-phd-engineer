import { getStore } from "@/lib/store";
import { gitLog } from "@/lib/git";
import { codeRoot } from "@/lib/projectPaths";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Commit history for the version-travel view. ?limit= (default 40, max 200). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  if (!p) return fail("project not found", 404);
  const limit = Number(new URL(req.url).searchParams.get("limit")) || 40;
  // Frappe → history of the actual app repo under the bench, not rootPath.
  return json({ commits: await gitLog(codeRoot(p) ?? p.rootPath, limit) });
}
