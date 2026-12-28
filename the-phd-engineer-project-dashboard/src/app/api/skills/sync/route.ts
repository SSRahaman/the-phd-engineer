import { caller, fail, json, readJson } from "@/lib/api";
import { notYourDevice, speaksFor } from "@/lib/claude/sync";
import { DEVICE_ID, getDevice, touchDevice } from "@/lib/devices";
import { skillRoute } from "@/lib/skills/http";
import { syncInstalls } from "@/lib/skills/sync";

/**
 * POST /api/skills/sync { deviceId?, installed: [{ name, digest, seq, scope, lite }] }
 *   → { updates, autoInstall, removed }
 *
 * A computer says what it has installed and learns what to update. Called by the agent when a
 * Claude Code session starts, so it needs READ permission only — the same token that reads skills.
 * >>> RULE: a device token reports for its OWN device and no other (`speaksFor`); `deviceId` in the
 * body is only needed by a caller that carries none (an API key shared by a person's machines).
 * >>> Only published versions are offered. Nothing here tells a device about a waiting version.
 */
export async function POST(req: Request) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const body = await readJson<{ deviceId?: unknown; installed?: unknown }>(req, "any");
    const named = typeof body.deviceId === "string" ? body.deviceId : null;
    if (p.deviceId && named && named !== p.deviceId) return fail("this sign-in belongs to another machine — run `phd login` on this machine to give it its own", 403);
    const deviceId = p.deviceId ?? named;
    if (!deviceId || !DEVICE_ID.test(deviceId)) return fail("deviceId is required — run `phd login` on this machine");
    const device = await getDevice(deviceId);
    if (!device) return fail("unknown device — run `phd login` on this machine", 404);
    if (!speaksFor(p, device)) return fail(notYourDevice(p, device), 403);
    if (device.offline) return fail("Device is offline. Resume it in Devices.", 403);
    const result = await syncInstalls(device.id, body.installed);
    touchDevice(device.id);
    return json(result);
  });
}
