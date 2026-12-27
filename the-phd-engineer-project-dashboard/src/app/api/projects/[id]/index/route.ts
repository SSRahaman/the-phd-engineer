import { getStore } from "@/lib/store";
import { json, fail, caller, readJson, withBody } from "@/lib/api";
import { cleanIndex } from "@/lib/projectIndex";
import { getIndexStamp, reportingDevice, saveIndexStamp } from "@/lib/deviceData";
import { tell } from "@/lib/live";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Store an index a DEVICE computed. Body: `{ index: ProjectIndex, deviceId?, root? }`.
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
    const b = await readJson<{ index?: unknown; deviceId?: unknown; root?: string }>(req);
    const index = cleanIndex(b.index);
    if (typeof index === "string") return fail(index);
    if (!(await (await getStore()).getProjectInfo(id))) return fail("project not found", 404);
    const device = await reportingDevice(who, b.deviceId, false);
    if ("error" in device) return fail(device.error, device.status);
    const project = await (await getStore()).saveProjectIndex(id, index);
    if (!project) return fail("project not found", 404);
    const stamp = await saveIndexStamp(id, { ...device, fileCount: index.fileCount, root: b.root });
    tell({ area: "index", by: stamp.deviceName ?? "a device", projectId: id, text: `${project.name} was re-indexed${stamp.deviceName ? ` from ${stamp.deviceName}` : ""}` });
    return json({ ok: true, indexedAt: stamp.at, fileCount: index.fileCount, features: index.features.length });
  });
}

/** When this project was last indexed, and from which device. `indexed: false` until a device has sent one. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const stamp = await getIndexStamp(id);
  return json(stamp ? { indexed: true, ...stamp } : { indexed: false, how: "Run `phd index` in the project folder on the machine that has the code." });
}
