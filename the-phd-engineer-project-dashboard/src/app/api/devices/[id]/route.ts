import { caller, fail, json, readJson, withBody, notText, tooLong } from "@/lib/api";
import { DEVICE_PAUSES } from "@/lib/store/collections";
import { getDocStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { deviceRefusal, getDevice, keyThatStays, patchDevice, removeDevice, signedOutWith, wrongPaths } from "@/lib/devices";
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

/** Rename a device, or correct where its projects are checked out — your own (any, with admin; a token: its own). */
export async function PATCH(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const existing = await getDevice(id);
  if (!existing) return fail("no such device", 404);
  const refused = deviceRefusal(p, existing);
  if (refused) return fail(refused, 403);
  return withBody(async () => {
    const body = await readJson<{ name?: string; paths?: unknown; offline?: unknown }>(req, { name: 1, paths: 1, offline: 1 });
    const odd = wrongPaths(body.paths), wrong = notText(body, "name") ?? tooLong("The name", body.name?.trim(), 80) ?? (odd ? fail(odd) : null)
      ?? (body.offline === undefined || typeof body.offline === "boolean" ? null : fail("offline must be true or false. Nothing was saved."));
    if (wrong) return wrong;
    if (typeof body.offline === "boolean") {
      if (p.kind === "token") return fail("Manage online status from the dashboard",403);
      const docs = await getDocStore();
      if (body.offline) await docs.set(DEVICE_PAUSES, id, { at: new Date().toISOString() });
      else await docs.delete(DEVICE_PAUSES, id);
    }
    const d = await patchDevice(id, body);
    if (!d) return fail("no such device", 404);
    publish({ area: "devices", action: "update", projectId: null, entityId: id, by: p.name });
    return json(d);
  });
}

/**
 * Remove a device: its tokens are revoked in the same step, so the machine can no longer sync.
 * The sessions it already sent stay — they are history. To use it again: `phd login`.
 * `openKey` names an access key with which it still comes in, because the key belongs to another computer. `alsoOut` names
 * the other computers that are signed out too, because the key they use belongs to this one.
 * >>> Who may: see `deviceRefusal` — a device itself, the person it belongs to, or an owner.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const { id } = await ctx.params;
  const d = await getDevice(id);
  if (!d) return fail("no such device", 404);
  const refused = deviceRefusal(p, d);
  if (refused) return fail(refused, 403);
  // Asked first: after the removal an error here would say that nothing was removed.
  const [openKey, alsoOut] = await Promise.all([keyThatStays(d), signedOutWith(id)]);
  if (!(await removeDevice(id))) return fail("no such device", 404);
  audit("device.remove", { actor: p.name, userId: p.userId, detail: d.name });
  publish({ area: "devices", action: "delete", projectId: null, entityId: id, by: p.name });
  return json({ ok: true, openKey, alsoOut });
}
