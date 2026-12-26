import { caller, fail, json } from "@/lib/api";
import { filePlaces, housekeepingIfDue, UsageUnknown } from "@/lib/files";

/**
 * GET → { places: { <attachment id>: [{ type, id, label, projectId }] }, titles: { <session id>: title }, added }
 * Where every pasted file is used: the slow half of the Files page, asked for after the list (GET /api/files?list=1).
 * A file without an entry is shown nowhere. That holds for files that were there when this was asked, not for later ones.
 * `?pasted=0`: the list holds no pasted file, so nothing is searched. `added` > 0: files turned up that no list showed yet.
 * 503: the workspace could not be read in full, so what is unused is not known.
 */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  try {
    const answer = filePlaces(new URL(req.url).searchParams.get("pasted") !== "0");
    housekeepingIfDue();   // after the search above has begun, so that a person does not wait for the clean-up's own
    return json(await answer);
  } catch (e) {
    if (e instanceof UsageUnknown) return fail(e.message, 503);
    throw e;
  }
}
