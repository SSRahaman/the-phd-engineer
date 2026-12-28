import { caller, fail, json, readJson } from "@/lib/api";
import { getDevice } from "@/lib/devices";
import { ownerKey, skillRoute } from "@/lib/skills/http";
import { announceUpload } from "@/lib/skills/uploads";

/**
 * POST /api/skills/uploads — open an upload session with the file LIST ({ name, note?, files }).
 * 200 { unchanged: true }: the newest version already has exactly these files.
 * 201: the files the bucket does not have yet; send those, then commit.
 * >>> RULE: a computer the person paused in Devices sends nothing, here as in `skills/sync`. It is
 * refused before the body is read, so no upload session is left open.
 */
export async function POST(req: Request) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    if (p.deviceId && (await getDevice(p.deviceId))?.offline) return fail("Device is offline. Resume it in Devices.", 403);
    const start = await announceUpload(await readJson(req, { name: 1, note: 1, files: 1, page: 1, more: 1, manifestId: 1 }), ownerKey(p));
    return json(start, "manifestId" in start ? 202 : start.unchanged ? 200 : 201);
  });
}
