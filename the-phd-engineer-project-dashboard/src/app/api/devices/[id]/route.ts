import { caller, fail, json, readJson, withBody } from "@/lib/api";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { getDevice, patchDevice, removeDevice } from "@/lib/devices";
import { listClaudeFiles } from "@/lib/claude/sync";

type Ctx = { params: Promise<{ id: string }> };

/** One device, with the `.claude` memory files and skills it last reported. */
export async function GET(req: Request, ctx: Ctx) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const device = await getDevice(id);
  if (!device) return fail("no such device", 404);
  return json({ device, files: await listClaudeFiles(id) });
}

/** Rename a device, or correct where its projects are checked out. */
export async function PATCH(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  return withBody(async () => {
    const d = await patchDevice(id, await readJson(req));
    if (!d) return fail("no such device", 404);
    publish({ area: "devices", action: "update", projectId: null, entityId: id, by: p.name });
    return json(d);
  });
}

/**
 * Remove a device: its tokens are revoked in the same step, so the machine can no longer sync.
 * The sessions it already sent stay — they are history. To use it again: `phd login`.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  // A device token must not be able to remove OTHER devices; only a person (or that device itself).
  const { id } = await ctx.params;
  if (p.kind === "token" && p.deviceId !== id) return fail("only a person at the dashboard can remove another device", 403);
  const d = await getDevice(id);
  if (!d || !(await removeDevice(id))) return fail("no such device", 404);
  audit("device.remove", { actor: p.name, userId: p.userId, detail: d.name });
  publish({ area: "devices", action: "delete", projectId: null, entityId: id, by: p.name });
  return json({ ok: true });
}
