import { caller, fail, json, readJson, withBody, notWhole } from "@/lib/api";
import { getFileSettings, MAX_DAYS } from "@/lib/attachments";
import { publish } from "@/lib/live";
import { getStore } from "@/lib/store";
import { cleanAttachments, UsageUnknown } from "@/lib/files";

/**
 * Delete attachments that nothing shows. `{ project?, olderThanDays? }` — with no age given, the
 * workspace's retention setting is used, where 0 means that they are kept for ever; `olderThanDays: 0` removes every unused one now.
 * >>> RULE: what is there and wrong is refused, because this deletes for good. "a year" was read as 0, so a picture of yesterday
 * was gone, and a project that is no text meant the pictures of all projects (#card1797).
 * 503 = the workspace could not be read in full; nothing was deleted.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ project?: unknown; olderThanDays?: unknown }>(req, { project: 1, olderThanDays: 1 });
    const wrong = notWhole("olderThanDays", body.olderThanDays, 0, MAX_DAYS, "Nothing was deleted."); if (wrong) return wrong;
    if (body.project !== undefined && (typeof body.project !== "string" || !body.project)) return fail('project must be the id of a project, or "_none" for the pictures of no project. Nothing was deleted.');
    const days = body.olderThanDays === undefined ? (await getFileSettings()).attachmentRetentionDays : Number(body.olderThanDays);
    if (body.olderThanDays === undefined && days === 0) return json({ deleted: 0, bytes: 0, olderThanDays: days });
    const projectId = body.project === "_none" ? null : body.project as string | undefined;
    if (projectId && !(await (await getStore()).getProjectInfo(projectId))) return fail("There is no such project. Nothing was deleted.", 404);
    let r;
    try { r = await cleanAttachments({ projectId, olderThanDays: days }); } catch (e) {
      if (e instanceof UsageUnknown) return fail(e.message, 503);
      throw e;
    }
    if (r.deleted) publish({ area: "attachments", action: "delete", projectId: projectId ?? null, entityId: null, by: p.name });
    return json({ ...r, olderThanDays: days });
  });
}
