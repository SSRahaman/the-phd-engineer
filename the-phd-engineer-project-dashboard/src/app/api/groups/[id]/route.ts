import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { sanitizeHtml } from "@/lib/sanitize";

type Ctx = { params: Promise<{ id: string }> };

/** One group + its member projects. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const g = await (await getStore()).getGroup(id);
  return g ? json(g) : fail("group not found", 404);
}

/** Rename / re-describe a group. Body: subset of { name, description }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ name?: string; description?: string }>(req);
  const patch: { name?: string; description?: string | null } = {};
  if (b.name !== undefined) patch.name = b.name.trim().slice(0, 200);
  if (b.description !== undefined) patch.description = b.description ? sanitizeHtml(b.description).slice(0, 40000) : null;
  const g = await (await getStore()).updateGroup(id, patch);
  return g ? json(g) : fail("group not found", 404);
}

/** Delete a group — its member projects are detached (never deleted), not the projects. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteGroup(id);
  return json({ ok: true });
}
