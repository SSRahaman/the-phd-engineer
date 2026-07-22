import { getStore } from "@/lib/store";
import { indexProject } from "@/lib/indexer";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Run the indexer (the automation): walk the project's rootPath → size, tech
 * stack, dir tree (bubble), feature↔dir map — then persist. Triggered by the UI
 * button, the MCP tool, or later a scheduler. Never a manual AI edit of the map.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const denied = await guard(_req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);
  if (!project.rootPath) return fail("set the project's root path first — there's nothing to index", 400);
  try {
    const index = await indexProject(project.rootPath);
    const updated = await store.saveProjectIndex(id, index);
    return json({ ok: true, sizeBytes: index.sizeBytes, fileCount: index.fileCount, tech: index.techStack.length, features: index.features.length, project: updated });
  } catch (e) {
    return fail(`indexing failed: ${(e as Error).message}`, 500);
  }
}
