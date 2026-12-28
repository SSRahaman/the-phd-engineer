import { getStore } from "@/lib/store";
import { appOfBench } from "@/lib/benchReports";
import { reportingDevice, saveGitSnapshot } from "@/lib/deviceData";
import { cleanPath } from "@/lib/devices";
import { publish } from "@/lib/live";
import { json, fail, caller, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A device reports the git state of its checkout. Body:
 * `{ deviceId, at?, repos: [{ app?, root, branch, upstream, remoteUrl, ahead, behind,
 *    fetchedAt?, changed: [{ code, path }], lastCommit, log: [commit] }] }`.
 * One repo for an ordinary project; one per app for a Frappe bench (`app` names it). An app that is linked to another dashboard comes
 * with `elsewhere: true` and without its commits and changed files (#card1715).
 *
 * Replaces that device's previous report. `remoteUrl` is reduced to a browsable URL before it is
 * stored, so a token embedded in a remote never lands in the database (`lib/deviceData`).
 * `kept`: one app of the bench reported alone, and the report of the whole bench stays (`lib/benchReports.ts`).
 * The answer names the project app of now, as the one to a facet does (#card1659).
 * >>> Only for a device the caller speaks for, shown under its registered name, and never dated
 * after the server's now (`reportingDevice`, `saveGitSnapshot`). A `deviceName` in the body is ignored.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson<{ deviceId?: unknown; at?: string; repos?: unknown }>(req, "any");
    if (typeof b.deviceId !== "string" || !b.deviceId.trim()) return fail("deviceId is required");
    if (!Array.isArray(b.repos)) return fail("repos (an array) is required");
    const project = await (await getStore()).getProjectInfo(id);
    if (!project) return fail("project not found", 404);
    const device = await reportingDevice(who, b.deviceId, true);
    if ("error" in device) return fail(device.error, device.status);
    // >>> RULE (#card1657): no error here. The hooks of an older `phd` would then leave out what they do next, the documentation.
    const [only] = b.repos as ({ app?: unknown; root?: unknown; remoteUrl?: unknown } | null)[];
    if (b.repos.length === 1 && !only?.app && await appOfBench(project, device.deviceId!, device.paths[id], cleanPath(only?.root), only?.remoteUrl)) {
      return json({ ok: true, at: new Date().toISOString(), repos: 0, kept: true, frappeApp: project.frappeApp });
    }
    const snap = await saveGitSnapshot(id, { deviceId: device.deviceId!, deviceName: device.deviceName, at: b.at, repos: b.repos });
    publish({ area: "git", projectId: id, entityId: snap.deviceId, action: "sync", by: snap.deviceName });
    return json({ ok: true, at: snap.at, repos: snap.repos.length, frappeApp: project.frappeApp });
  });
}
