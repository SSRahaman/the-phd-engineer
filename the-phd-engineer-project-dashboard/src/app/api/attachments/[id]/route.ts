import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { getAttachment, setAttachmentProject } from "@/lib/attachments";
import { publish } from "@/lib/live";

/** File an attachment under a project (or under none): `{ projectId: "<id>" | null }`. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  if (!(await getAttachment(id))) return fail("no such file", 404);
  return withBody(async () => {
    const body = await readJson<{ projectId?: unknown }>(req, { projectId: 1 });
    const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : null;
    if (projectId && !(await (await getStore()).getProjectInfo(projectId))) return fail("no such project", 404);
    if (!(await setAttachmentProject(id, projectId))) return fail("no such file", 404);   // deleted in this moment
    publish({ area: "attachments", action: "update", projectId, entityId: id, by: p.name });
    return json({ ok: true, projectId });
  });
}
