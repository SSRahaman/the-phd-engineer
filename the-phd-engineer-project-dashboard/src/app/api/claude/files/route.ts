import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { DEVICE_ID, getDevice, touchDevice } from "@/lib/devices";
import { saveClaudeFiles } from "@/lib/claude/sync";

/**
 * A device reports its `.claude` memory files (with content) and its installed skills (names
 * and descriptions only). Each report REPLACES the previous one for that device.
 */
export async function PUT(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; files?: unknown }>(req);
    const deviceId = typeof body.deviceId === "string" && DEVICE_ID.test(body.deviceId) ? body.deviceId : null;
    if (!deviceId || !(await getDevice(deviceId))) return fail("unknown device — run `phd login` on this machine", 404);
    touchDevice(deviceId);
    return json({ ok: true, saved: await saveClaudeFiles(deviceId, body.files) });
  });
}
