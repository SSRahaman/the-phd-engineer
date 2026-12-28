import { getStore } from "@/lib/store";
import { cleanText } from "@/lib/sanitize";
import { doneBy, json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Edit what a connection IS (role) or what the two share (note). */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ role?: string; note?: string }>(req);
  const c = await (await getStore()).updateAppConnection(id, {
    ...(b.role !== undefined ? { role: b.role.trim().slice(0, 80) || null } : {}),
    ...(b.note !== undefined ? { note: b.note ? cleanText(b.note).slice(0, 4000) : null } : {}),
  });
  return c ? json(c) : fail("connection not found", 404);
}

/** Disconnect — it goes to the BIN, restorable like everything else. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteAppConnection(id, doneBy(req));
  return json({ ok: true, binned: true });
}
