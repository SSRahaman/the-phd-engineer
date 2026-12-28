import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { DEVICE_PAUSED } from "@/lib/auth/policy";
import { DEVICE_ID, getDevice, touchDevice } from "@/lib/devices";
import { notYourDevice, saveClaudeFiles, speaksFor } from "@/lib/claude/sync";

/**
 * A device reports its `.claude` memory files (with content) and its installed skills (names
 * and descriptions only). Each report REPLACES the previous one for that device.
 * >>> RESTRICTION: only that device's own token, or its owner, may replace it (see `speaksFor`) —
 * the report is shown under the device's name, and device ids are listed to every reader.
 */
export async function PUT(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; files?: unknown }>(req, "any");
    const deviceId = typeof body.deviceId === "string" && DEVICE_ID.test(body.deviceId) ? body.deviceId : null;
    const device = deviceId ? await getDevice(deviceId) : null;
    if (!deviceId || !device) return fail("unknown device — run `phd login` on this machine", 404);
    if (!speaksFor(p, device)) return fail(notYourDevice(p, device), 403);
    if (device.offline) return json(DEVICE_PAUSED, 403);
    touchDevice(deviceId);
    return json({ ok: true, saved: await saveClaudeFiles(deviceId, body.files) });
  });
}
