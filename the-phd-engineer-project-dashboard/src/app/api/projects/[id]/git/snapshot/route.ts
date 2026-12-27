import { getStore } from "@/lib/store";
import { reportingDevice, saveGitSnapshot } from "@/lib/deviceData";
import { publish } from "@/lib/live";
import { json, fail, caller, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A device reports the git state of its checkout. Body:
 * `{ deviceId, at?, repos: [{ app?, root, branch, upstream, remoteUrl, ahead, behind,
 *    fetchedAt?, changed: [{ code, path }], lastCommit, log: [commit] }] }`.
 * One repo for an ordinary project; one per app for a Frappe bench (`app` names it).
 *
 * Replaces that device's previous report. `remoteUrl` is reduced to a browsable URL before it is
 * stored, so a token embedded in a remote never lands in the database (`lib/deviceData`).
 * The answer names the project app of now, as the one to a facet does (#card1659).
 * >>> Only for a device the caller speaks for, shown under its registered name, and never dated
 * after the server's now (`reportingDevice`, `saveGitSnapshot`). A `deviceName` in the body is ignored.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson<{ deviceId?: unknown; at?: string; repos?: unknown }>(req);
    if (typeof b.deviceId !== "string" || !b.deviceId.trim()) return fail("deviceId is required");
    if (!Array.isArray(b.repos)) return fail("repos (an array) is required");
    const project = await (await getStore()).getProjectInfo(id);
    if (!project) return fail("project not found", 404);
    const device = await reportingDevice(who, b.deviceId, true);
    if ("error" in device) return fail(device.error, device.status);
    const snap = await saveGitSnapshot(id, { deviceId: device.deviceId!, deviceName: device.deviceName, at: b.at, repos: b.repos });
    publish({ area: "git", projectId: id, entityId: snap.deviceId, action: "sync", by: snap.deviceName });
    return json({ ok: true, at: snap.at, repos: snap.repos.length, frappeApp: project.frappeApp });
  });
}
