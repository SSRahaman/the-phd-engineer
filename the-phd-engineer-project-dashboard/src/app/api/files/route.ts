import { caller, doneBy, fail, json, readJson, withBody } from "@/lib/api";
import { publish } from "@/lib/live";
import { deleteFiles, housekeepingIfDue, listFileInfo, listFiles, UsageUnknown } from "@/lib/files";
import { MOST_FILES, type FileKind } from "@/lib/fileList";

/**
 * FILES — every uploaded file in one list (see lib/files.ts).
 *
 * GET    ?project=<id|_none>&kind=attachment|asset|drive&q=&unused=1&limit=
 *        → { files, totals: { count, bytes, unused, unusedBytes }, retentionDays }
 *        Needs a search through everything ever written (seconds), because it says where each file is used.
 *        ?list=1[&project=] → { files, projects, retentionDays }: every file of that view at once, without
 *        `usedIn` and totals. Where they are used: GET /api/files/places. That is how the page asks.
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
  const q = new URL(req.url).searchParams;
  if (q.get("list") === "1") {
    if (q.get("unused") === "1") return fail("list=1 does not look up where files are used, so it cannot say which are unused.");
    return json(await listFileInfo(q.get("project"), p));
  }
  housekeepingIfDue();
  const kind = KINDS.find((k) => k === q.get("kind")) ?? null;
  try {
    return json(await listFiles({ project: q.get("project"), kind, q: q.get("q"), unused: q.get("unused") === "1", limit: Number(q.get("limit")) || undefined }, p));
  } catch (e) {
    if (e instanceof UsageUnknown) return fail(e.message, 503);
    throw e;
  }
}

export async function DELETE(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ ids?: { kind?: unknown; id?: unknown }[]; force?: unknown }>(req, { ids: 1, force: 1 });
    if (!Array.isArray(body.ids)) return fail("ids must be a list of { kind, id }. Nothing was deleted.");
    if (body.ids.length > MOST_FILES) return fail(`These are ${body.ids.length.toLocaleString("en")} files, and ${MOST_FILES.toLocaleString("en")} is the most in one call. Nothing was deleted.`, 413);
    const wrong = body.ids.findIndex((f) => typeof f?.id !== "string" || !f.id || !KINDS.includes(f.kind as FileKind));
    if (wrong >= 0) return fail(`File ${wrong + 1} of the list needs an id and a kind: ${KINDS.join(", ")}. Nothing was deleted.`);
    if (body.force !== undefined && typeof body.force !== "boolean") return fail("force must be true or false. Nothing was deleted.");
    let r;
    try { r = await deleteFiles(body.ids, body.force === true, doneBy(req)); } catch (e) {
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
