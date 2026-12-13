import { caller, json, readJson, withBody } from "@/lib/api";
import { getFileSettings } from "@/lib/attachments";
import { publish } from "@/lib/live";
import { cleanAttachments } from "@/lib/files";

/**
 * Delete attachments that nothing shows. `{ project?, olderThanDays? }` — with no age given, the
 * workspace's retention setting is used; `olderThanDays: 0` removes every unused one now.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ project?: unknown; olderThanDays?: unknown }>(req);
    const days = body.olderThanDays === undefined ? (await getFileSettings()).attachmentRetentionDays : Math.max(0, Math.floor(Number(body.olderThanDays)) || 0);
    const projectId = body.project === "_none" ? null : typeof body.project === "string" && body.project ? body.project : undefined;
    const r = await cleanAttachments({ projectId, olderThanDays: days });
    if (r.deleted) publish({ area: "attachments", action: "delete", projectId: projectId ?? null, entityId: null, by: p.name });
    return json({ ...r, olderThanDays: days });
  });
}
