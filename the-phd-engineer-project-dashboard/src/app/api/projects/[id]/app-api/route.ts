import { cleanAppApi, connectedApps, dropAppApi, readAppApi, saveAppApi } from "@/lib/appApi";
import { reportingDevice } from "@/lib/deviceData";
import { publish } from "@/lib/live";
import { getStore } from "@/lib/store";
import { caller, fail, json, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * What a Frappe app of this project offers: its functions and DocTypes (`lib/appApi.ts`). `?app=` and `?branch=` choose one of
 * several lists. Without them it is the newest one of the project's own app, or of another app when that one offers nothing.
 * → `{ lists, api, connected }`. `connected` names the Frappe apps this project is connected to, when it has no list of its own.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const project = await (await getStore()).getProjectInfo(id);
  if (!project) return fail("project not found", 404);
  const q = new URL(req.url).searchParams, answer = await readAppApi(project, { app: q.get("app"), branch: q.get("branch") });
  return json({ ...answer, connected: answer.lists.length ? [] : await connectedApps(project) });
}

/**
 * A computer sends what one app offers. Body: `{ deviceId?, data: { app, branch, commitAt, commits, folder, functions, docTypes, left } }`, as
 * the agent's `lib/index/frappeApi.mjs` makes it. The projects that are connected to the app hear what changed.
 * Or `{ app, apart: true }`: the app has a project of its own now, and its lists leave this one.
 * → `{ ok, kept?, from? }`: `kept` when the list of the computer `from` stays, because it has something that is not here yet.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  const project = await (await getStore()).getProjectInfo(id);
  if (!project) return fail("project not found", 404);
  return withBody(async () => {
    const b = await readJson<{ deviceId?: unknown; data?: { apart?: unknown } | null }>(req, "any"), sent = cleanAppApi(b.data);
    if (!sent) return fail("data needs `app`: the name of an app that is not one of Frappe's own");
    const device = await reportingDevice(who, b.deviceId, false);
    if ("error" in device) return fail(device.error, device.status);
    if (b.data?.apart === true) await dropAppApi(project, sent.app);
    else {
      const newer = await saveAppApi(project, sent, device);
      if (newer) return json({ ok: true, kept: true, from: newer.deviceId === device.deviceId ? "another folder on this computer" : newer.deviceName });
    }
    publish({ area: "index", projectId: id, entityId: "app-api", action: "sync", by: device.deviceName });
    return json({ ok: true });
  });
}
