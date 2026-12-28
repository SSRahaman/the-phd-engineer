import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { getAttachment, setAttachmentProject } from "@/lib/attachments";
import { publish } from "@/lib/live";

/**
 * File an attachment under a project (or under none): `{ projectId: "<id>" | null }`.
 * >>> RULE: only null takes it out of its project. Left out or misspelt it did so too, and the search for its place leaves such a
 * file alone for good (`setAttachmentProject`, #card1797).
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  if (!(await getAttachment(id))) return fail("no such file", 404);
  return withBody(async () => {
    const body = await readJson<{ projectId?: unknown }>(req, { projectId: 1 });
    const { projectId } = body;
    if (projectId !== null && (typeof projectId !== "string" || !projectId.trim())) return fail("projectId must be the id of a project, or null for no project. Nothing was saved.");
    if (projectId && !(await (await getStore()).getProjectInfo(projectId))) return fail("There is no project with this id. Nothing was saved.", 404);
    if (!(await setAttachmentProject(id, projectId))) return fail("no such file", 404);   // deleted in this moment
    publish({ area: "attachments", action: "update", projectId, entityId: id, by: p.name });
    return json({ ok: true, projectId });
  });
}
