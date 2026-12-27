import { connectRemote } from "@/lib/autoRepository";
import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { cleanPath, getDevice, linkDevicePath } from "@/lib/devices";
import { notYourDevice, speaksFor } from "@/lib/claude/sync";

/**
 * Tie a folder on a device to a project: `{ deviceId, projectId, path }` (`path: null` unlinks).
 * The path is only ever compared with other paths — the server never opens it.
 * >>> Only for the caller's own device (`speaksFor`): a device's links decide which project its
 * sessions are filed under.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; projectId?: unknown; path?: unknown; remoteUrl?:unknown }>(req);
    const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    if (!projectId || !(await (await getStore()).getProjectInfo(projectId))) return fail("no such project", 404);
    const path = body.path === null ? null : cleanPath(body.path);
    if (body.path !== null && !path) return fail("path must be an absolute folder path");
    const mine = await getDevice(deviceId);
    if (mine && !speaksFor(p, mine)) return fail(notYourDevice(p, mine), 403);
    if (mine?.offline) return fail("Resume this device in Devices.",403);
    const device = await linkDevicePath(deviceId, projectId, path);
    if (!device) return fail("unknown device — run `phd login` on this machine", 404);
    publish({ area: "devices", action: "update", projectId, entityId: deviceId, by: device.name });
    const repository = path && body.remoteUrl ? await connectRemote(projectId,body.remoteUrl,p) : null;
    return json({ ok: true, device, repository });
  });
}
