import { getStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";
import { writeProjectKeyFile } from "@/lib/projectKeyFile";
import { recordActivity } from "@/lib/activity";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Write (or regenerate) this project's `tpe-api-key.json` into its folder — for EXISTING
 * projects, not just ones being created. Revokes the key any prior file held. The folder is
 * required (that's where the file goes).
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const project = await (await getStore()).getProject(id);
  if (!project) return fail("project not found", 404);
  if (!project.rootPath) return fail("this project has no folder yet — set a root path first, then write the key file");
  const result = await writeProjectKeyFile(project.rootPath, project.name);
  if (result.ok) recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `Wrote the API key file for ${project.name}`, kind: "project", projectId: id });
  return json(result, result.ok ? 200 : 400);
}
