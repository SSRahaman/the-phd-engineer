import { getStore } from "@/lib/store";
import { isSafeDocKey } from "@/lib/store/docs";
import { json, fail, caller, readJson, withBody } from "@/lib/api";
import { cleanIndex } from "@/lib/projectIndex";
import { benchApps, strayApp } from "@/lib/benchReports";
import { getIndexStamp, reportingDevice, saveIndexStamp } from "@/lib/deviceData";
import { cleanPath } from "@/lib/devices";
import { appFolder } from "@/lib/projectPaths";
import { tell } from "@/lib/live";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Store an index a DEVICE computed. Body: `{ index: ProjectIndex, deviceId?, root?, bench?, leftOut? }`. `bench`: the bench in which
 * `phd index` ran, so a person asked there for the app in `root`. Without it, one app is not taken for the whole bench
 * (`lib/benchReports.ts`). `leftOut`: what the limits of `phd` took away, a sentence each, for the page **Code** (#card1801).
 *
 * >>> The server cannot index — the code is not here. `phd index` walks the folder on the user's
 * machine (size, tech, dir tree, feature ↔ dir map, the import graph) and sends the result; this
 * route validates it (`lib/projectIndex`) and saves it with who sent it and when.
 * >>> A `deviceId` must be a device the caller speaks for; the name stored is its registered one
 * (`reportingDevice`). A `deviceName` in the body is ignored.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id } = await ctx.params;
  return withBody(async () => {
    const b = await readJson<{ index?: unknown; deviceId?: unknown; root?: string; bench?: unknown; leftOut?: unknown }>(req, "any");
    const index = cleanIndex(b.index);
    if (typeof index === "string") return fail(index);
    const info = await (await getStore()).getProjectInfo(id);
    if (!info) return fail("project not found", 404);
    const device = await reportingDevice(who, b.deviceId, false);
    if ("error" in device) return fail(device.error, device.status);
    const root = cleanPath(b.root), app = b.bench ? null : await strayApp(info, device.paths[id], root, index.dirTree);
    if (app) {
      // `phd` up to 0.3.6 also sends this from the bench, for the project app that it heard at the last `phd link`: hence that command
      const place = appFolder(root), home = device.paths[id];
      const bench = place && place.app === app.name ? place.bench : device.deviceId && (await benchApps(info, device.deviceId, home)).length ? home : null;
      const more = !app.own ? "" : app.listed ? `. To show ${app.name} only, choose Set as project app in the dashboard, under Code and Frappe`
        : bench ? ". If that is refused too, update phd on this computer: open Connect in the dashboard" : "";
      return fail(`This project is the whole bench, so the code of ${app.name} alone does not take its place. Run ${bench ? `phd link and then phd index in ${bench}` : "phd index on a computer that has the bench"}${more}`, 409);
    }
    const project = await (await getStore()).saveProjectIndex(id, index);
    if (!project) return fail("project not found", 404);
    const stamp = await saveIndexStamp(id, { ...device, fileCount: index.fileCount, root: b.root, leftOut: b.leftOut });
    tell({ area: "index", by: stamp.deviceName ?? "a device", projectId: id, text: `${project.name} was re-indexed${stamp.deviceName ? ` from ${stamp.deviceName}` : ""}` });
    return json({ ok: true, indexedAt: stamp.at, fileCount: index.fileCount, features: index.features.length });
  });
}

/** When this project was last indexed, and from which device. `indexed: false` until a device has sent one. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!isSafeDocKey(id)) return fail("project not found", 404);   // no project has such an id, and the store refuses it (#card1675)
  const stamp = await getIndexStamp(id);
  return json(stamp ? { indexed: true, ...stamp } : { indexed: false, how: "Run `phd index` in the project folder on the machine that has the code." });
}
