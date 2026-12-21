import { caller, json, readJson } from "@/lib/api";
import { ownerKey, skillRoute } from "@/lib/skills/http";
import { announceUpload } from "@/lib/skills/uploads";

/**
 * POST /api/skills/uploads — open an upload session with the file LIST ({ name, note?, files }).
 * 200 { unchanged: true }: the newest version already has exactly these files.
 * 201: the files the bucket does not have yet; send those, then commit.
 */
export async function POST(req: Request) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    const start = await announceUpload(await readJson(req), ownerKey(p));
    return json(start, "manifestId" in start ? 202 : start.unchanged ? 200 : 201);
  });
}
