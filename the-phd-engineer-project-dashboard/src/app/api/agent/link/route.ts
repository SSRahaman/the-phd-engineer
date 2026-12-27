import { connectRemote } from "@/lib/autoRepository";
import { appInBench } from "@/lib/benchReports";
import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { cleanPath, getDevice, linkDevicePath } from "@/lib/devices";
import { notYourDevice, speaksFor } from "@/lib/claude/sync";

/**
 * Tie a folder on a device to a project: `{ deviceId, projectId, path }`. `path: null` unlinks, and `root` then says in which folder.
 * The path is only ever compared with other paths — the server never opens it.
 * An app inside the bench that is this project's folder there changes nothing: `lib/benchReports.ts`.
 * >>> Only for the caller's own device (`speaksFor`): a device's links decide which project its
 * sessions are filed under.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ deviceId?: unknown; projectId?: unknown; path?: unknown; root?: unknown; remoteUrl?:unknown }>(req);
    const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    const project = projectId ? await (await getStore()).getProjectInfo(projectId) : null;
    if (!project) return fail("no such project", 404);
    const path = body.path === null ? null : cleanPath(body.path);
    if (body.path !== null && !path) return fail("path must be an absolute folder path");
    const mine = await getDevice(deviceId);
    if (mine && !speaksFor(p, mine)) return fail(notYourDevice(p, mine), 403);
    if (mine?.offline) return fail("Resume this device in Devices.",403);
    const app = appInBench(project, mine?.paths[projectId], path ?? cleanPath(body.root));
    if (app) {
      // `phd` prints `repository`, in every version
      const repository = path && `${app} is a part of the bench in ${mine!.paths[projectId]}, which is linked already. That folder stays the one of this project, and ${app} needs no link of its own.`;
      return json({ ok: true, device: mine, repository });
    }
    const device = await linkDevicePath(deviceId, projectId, path);
    if (!device) return fail("unknown device — run `phd login` on this machine", 404);
    publish({ area: "devices", action: "update", projectId, entityId: deviceId, by: device.name });
    const repository = path && body.remoteUrl ? await connectRemote(projectId,body.remoteUrl,p) : null;
    return json({ ok: true, device, repository });
  });
}
