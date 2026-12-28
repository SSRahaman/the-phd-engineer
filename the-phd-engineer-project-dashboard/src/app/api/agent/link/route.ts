import { connectRemote } from "@/lib/autoRepository";
import { appInBench, appOfBench } from "@/lib/benchReports";
import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { DEVICE_PAUSED } from "@/lib/auth/policy";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { cleanPath, folderLeftOut, getDevice, linkDevicePath } from "@/lib/devices";
import { notYourDevice, speaksFor } from "@/lib/claude/sync";

/**
 * Tie a folder on a device to a project: `{ deviceId, projectId, path }` (`path: null` unlinks).
 * The path is only ever compared with other paths — the server never opens it.
 * An app of the bench that is this project's folder there changes nothing, and neither does a clone of it: `lib/benchReports.ts`.
 * >>> Only for the caller's own device (`speaksFor`): a device's links decide which project its
 * sessions are filed under.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; projectId?: unknown; path?: unknown; remoteUrl?:unknown }>(req, "any");
    const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    const project = projectId ? await (await getStore()).getProjectInfo(projectId) : null;
    if (!project) return fail("no such project", 404);
    const path = body.path === null ? null : cleanPath(body.path), leftOut = folderLeftOut(body.path);
    if (body.path !== null && !path && !leftOut) return fail("path must be an absolute folder path");
    const mine = await getDevice(deviceId);
    if (mine && !speaksFor(p, mine)) return fail(notYourDevice(p, mine), 403);
    if (mine?.offline) return json(DEVICE_PAUSED, 403);
    // No refusal: the hooks send the folder before its conversation, and would send neither (#card1797).
    if (mine && leftOut) return json({ ok: true, device: mine, repository: leftOut });
    const bench = mine?.paths[projectId], app = mine && await appOfBench(project, mine.id, bench, path, body.remoteUrl);
    if (app) {
      // `phd` prints `repository`, in every version
      const more = appInBench(project, bench, path) ? `, and ${app} needs no link of its own.` : `. If the bench is gone, run phd link --unlink here, then phd link --project ${project.ref}.`;
      const repository = `${app} is a part of the bench in ${bench}, which is linked already. That folder stays the one of this project${more}`;
      return json({ ok: true, device: mine, repository });
    }
    const device = await linkDevicePath(deviceId, projectId, path);
    if (!device) return fail("unknown device — run `phd login` on this machine", 404);
    publish({ area: "devices", action: "update", projectId, entityId: deviceId, by: device.name });
    const repository = path && body.remoteUrl ? await connectRemote(projectId,body.remoteUrl,p) : null;
    return json({ ok: true, device, repository });
  });
}
