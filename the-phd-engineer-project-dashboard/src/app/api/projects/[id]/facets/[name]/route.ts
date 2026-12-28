import { getStore } from "@/lib/store";
import { isSafeDocKey } from "@/lib/store/docs";
import { FACETS, getFrappeFacet, getRustFacet, reportingDevice, saveFacet, type FacetName } from "@/lib/deviceData";
import { publish } from "@/lib/live";
import { json, fail, caller, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string; name: string }> };

const isFacet = (n: string): n is FacetName => (FACETS as readonly string[]).includes(n);

/**
 * A device-computed fact sheet about a project: `frappe` (the bench's apps and sites) or `rust`
 * (the Cargo workspace: crates, their kinds, features, internal dependencies, toolchain).
 * `null` until a device has reported one.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id, name } = await ctx.params;
  if (!isFacet(name)) return fail(`unknown facet — one of: ${FACETS.join(", ")}`, 404);
  if (!isSafeDocKey(id)) return fail("project not found", 404);   // no project has such an id, and the store refuses it (#card1675)
  return json({ facet: name === "frappe" ? await getFrappeFacet(id) : await getRustFacet(id) });
}

/**
 * A device reports a facet. Body: `{ deviceId?, data }` — `data` is the facet
 * (shapes in `lib/deviceData`). The last report wins; it is stored with who sent it and when.
 * For a Rust facet the project's framework is set to "rust" if it had none.
 * The answer names the project app of now: `phd` learns from it which app of a bench to index (#card1659).
 * >>> A `deviceId` must be a device the caller speaks for; the name stored is its registered one
 * (`reportingDevice`). A `deviceName` in the body is ignored.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const who = await caller(req); if (who instanceof Response) return who;
  const { id, name } = await ctx.params;
  if (!isFacet(name)) return fail(`unknown facet — one of: ${FACETS.join(", ")}`, 404);
  const store = await getStore();
  const project = await store.getProjectInfo(id);
  if (!project) return fail("project not found", 404);
  return withBody(async () => {
    const b = await readJson<{ deviceId?: unknown; data?: unknown }>(req, "any");
    if (!b.data || typeof b.data !== "object") return fail("data is required");
    const device = await reportingDevice(who, b.deviceId, false);
    if ("error" in device) return fail(device.error, device.status);
    const facet = await saveFacet(id, name, { ...device, data: b.data });
    if (!project.framework) await store.updateProject(id, { framework: name });
    publish({ area: "index", projectId: id, entityId: name, action: "sync", by: facet.deviceName });
    return json({ ok: true, facet, frappeApp: project.frappeApp });
  });
}
