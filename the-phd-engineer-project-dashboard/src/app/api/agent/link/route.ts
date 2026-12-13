import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { cleanPath, linkDevicePath } from "@/lib/devices";

/**
 * Tie a folder on a device to a project: `{ deviceId, projectId, path }` (`path: null` unlinks).
 * The path is only ever compared with other paths — the server never opens it.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; projectId?: unknown; path?: unknown }>(req);
    const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    if (!projectId || !(await (await getStore()).getProject(projectId))) return fail("no such project", 404);
    const path = body.path === null ? null : cleanPath(body.path);
    if (body.path !== null && !path) return fail("path must be an absolute folder path");
    const device = await linkDevicePath(deviceId, projectId, path);
    if (!device) return fail("unknown device — run `phd login` on this machine", 404);
    publish({ area: "devices", action: "update", projectId, entityId: deviceId, by: device.name });
    return json({ ok: true, device });
  });
}
