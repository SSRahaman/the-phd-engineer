import { getStore } from "@/lib/store";
import { FACETS, getFrappeFacet, getRustFacet, saveFacet, type FacetName } from "@/lib/deviceData";
import { publish } from "@/lib/live";
import { json, fail, guard, readJson } from "@/lib/api";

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
  return json({ facet: name === "frappe" ? await getFrappeFacet(id) : await getRustFacet(id) });
}

/**
 * A device reports a facet. Body: `{ deviceId?, deviceName?, data }` — `data` is the facet
 * (shapes in `lib/deviceData`). The last report wins; it is stored with who sent it and when.
 * For a Rust facet the project's framework is set to "rust" if it had none.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id, name } = await ctx.params;
  if (!isFacet(name)) return fail(`unknown facet — one of: ${FACETS.join(", ")}`, 404);
  const store = await getStore();
  const project = await store.getProject(id);
  if (!project) return fail("project not found", 404);
  const b = await readJson<{ deviceId?: string; deviceName?: string; data?: unknown }>(req);
  if (!b.data || typeof b.data !== "object") return fail("data is required");
  const facet = await saveFacet(id, name, { deviceId: b.deviceId, deviceName: b.deviceName, data: b.data });
  if (!project.framework) await store.updateProject(id, { framework: name });
  publish({ area: "index", projectId: id, entityId: name, action: "sync", by: facet.deviceName });
  return json({ ok: true, facet });
}
