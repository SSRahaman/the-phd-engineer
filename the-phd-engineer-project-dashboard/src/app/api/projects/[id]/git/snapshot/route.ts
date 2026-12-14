import { getStore } from "@/lib/store";
import { saveGitSnapshot } from "@/lib/deviceData";
import { DEVICE_ID } from "@/lib/devices";
import { publish } from "@/lib/live";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A device reports the git state of its checkout. Body:
 * `{ deviceId, deviceName?, at?, repos: [{ app?, root, branch, upstream, remoteUrl, ahead, behind,
 *    fetchedAt?, changed: [{ code, path }], lastCommit, log: [commit] }] }`.
 * One repo for an ordinary project; one per app for a Frappe bench (`app` names it).
 *
 * Replaces that device's previous report. `remoteUrl` is reduced to a browsable URL before it is
 * stored, so a token embedded in a remote never lands in the database (`lib/deviceData`).
 */
export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ deviceId?: string; deviceName?: string; at?: string; repos?: unknown }>(req);
  const deviceId = (b.deviceId ?? "").trim();
  if (!DEVICE_ID.test(deviceId)) return fail("deviceId is required");
  if (!Array.isArray(b.repos)) return fail("repos (an array) is required");
  if (!(await (await getStore()).getProject(id))) return fail("project not found", 404);
  const snap = await saveGitSnapshot(id, { deviceId, deviceName: b.deviceName, at: b.at, repos: b.repos });
  publish({ area: "git", projectId: id, entityId: deviceId, action: "sync", by: snap.deviceName });
  return json({ ok: true, at: snap.at, repos: snap.repos.length });
}
