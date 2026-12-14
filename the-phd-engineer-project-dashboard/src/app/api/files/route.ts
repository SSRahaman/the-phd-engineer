import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { publish } from "@/lib/live";
import { deleteFiles, housekeepingIfDue, listFiles, UsageUnknown, type FileKind } from "@/lib/files";

/**
 * FILES — every uploaded file in one list (see lib/files.ts).
 *
 * GET    ?project=<id|_none>&kind=attachment|asset|drive&q=&unused=1&limit=
 *        → { files, totals: { count, bytes, unused, unusedBytes }, retentionDays }
 * DELETE { ids: [{ kind, id }], force? } → { deleted, skipped: [{ kind, id, reason }] }
 *        An attachment that saved content still shows is skipped unless `force`. Assets and
 *        Drive files go to the bin; attachments are deleted for good.
 * 503    the workspace could not be read in full, so what is used is not known: nothing is listed
 *        as unused and nothing is deleted.
 */
const KINDS: readonly FileKind[] = ["attachment", "asset", "drive"];

export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  housekeepingIfDue();
  const q = new URL(req.url).searchParams;
  const kind = KINDS.find((k) => k === q.get("kind")) ?? null;
  try {
    return json(await listFiles({ project: q.get("project"), kind, q: q.get("q"), unused: q.get("unused") === "1", limit: Number(q.get("limit")) || undefined }));
  } catch (e) {
    if (e instanceof UsageUnknown) return fail(e.message, 503);
    throw e;
  }
}

export async function DELETE(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ ids?: unknown; force?: unknown }>(req);
    let r;
    try { r = await deleteFiles(body.ids, body.force === true); } catch (e) {
      if (e instanceof UsageUnknown) return fail(e.message, 503);
      throw e;
    }
    if (r.deleted) {
      publish({ area: "attachments", action: "delete", projectId: null, entityId: null, by: p.name });
      publish({ area: "trash", action: "update", projectId: null, entityId: null, by: p.name });
    }
    return json(r);
  });
}
