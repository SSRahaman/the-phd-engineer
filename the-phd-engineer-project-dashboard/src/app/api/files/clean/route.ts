import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getFileSettings } from "@/lib/attachments";
import { publish } from "@/lib/live";
import { cleanAttachments, UsageUnknown } from "@/lib/files";

/**
 * Delete attachments that nothing shows. `{ project?, olderThanDays? }` — with no age given, the
 * workspace's retention setting is used, where 0 means that they are kept for ever; `olderThanDays: 0` removes every unused one now.
 * 503 = the workspace could not be read in full; nothing was deleted.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ project?: unknown; olderThanDays?: unknown }>(req);
    const days = body.olderThanDays === undefined ? (await getFileSettings()).attachmentRetentionDays : Math.max(0, Math.floor(Number(body.olderThanDays)) || 0);
    if (body.olderThanDays === undefined && days === 0) return json({ deleted: 0, bytes: 0, olderThanDays: days });
    const projectId = body.project === "_none" ? null : typeof body.project === "string" && body.project ? body.project : undefined;
    let r;
    try { r = await cleanAttachments({ projectId, olderThanDays: days }); } catch (e) {
      if (e instanceof UsageUnknown) return fail(e.message, 503);
      throw e;
    }
    if (r.deleted) publish({ area: "attachments", action: "delete", projectId: projectId ?? null, entityId: null, by: p.name });
    return json({ ...r, olderThanDays: days });
  });
}
