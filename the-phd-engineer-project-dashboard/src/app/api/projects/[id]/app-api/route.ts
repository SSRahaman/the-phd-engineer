import { cleanAppApi, connectedApps, readAppApi, saveAppApi } from "@/lib/appApi";
import { reportingDevice } from "@/lib/deviceData";
import { publish } from "@/lib/live";
import { getStore } from "@/lib/store";
import { caller, fail, json, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * What a Frappe app of this project offers: its functions and DocTypes (`lib/appApi.ts`). `?app=` and `?branch=` choose one of
 * several lists; without them it is the newest one of the project's own app.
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
 * A computer sends what one app offers. Body: `{ deviceId?, data: { app, branch, commitAt, commits, functions, docTypes, left } }`, as
 * the agent's `lib/index/frappeApi.mjs` makes it. The projects that are connected to the app hear what changed.
 * → `{ ok, kept?, from? }`: `kept` when the list of the computer `from` stays, because it has something that is not here yet.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  const project = await (await getStore()).getProjectInfo(id);
  if (!project) return fail("project not found", 404);
  return withBody(async () => {
    const b = await readJson<{ deviceId?: unknown; data?: unknown }>(req), sent = cleanAppApi(b.data);
    if (!sent) return fail("data needs `app`: the name of an app that is not one of Frappe's own");
    const device = await reportingDevice(who, b.deviceId, false);
    if ("error" in device) return fail(device.error, device.status);
    const newer = await saveAppApi(project, sent, device);
    if (newer) return json({ ok: true, kept: true, from: newer.deviceName });
    publish({ area: "index", projectId: id, entityId: "app-api", action: "sync", by: device.deviceName });
    return json({ ok: true });
  });
}
