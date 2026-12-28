import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, withBody, tooLong, wrongWas } from "@/lib/api";
import { cleanText } from "@/lib/sanitize";
import { isStaleDoc } from "@/lib/store/rows";
import { MAX_GROUP_TEXT } from "@/lib/connections";

type Ctx = { params: Promise<{ id: string }> };

/** One group + its member projects. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const g = await (await getStore()).getGroup(id);
  return g ? json(g) : fail("group not found", 404);
}

/**
 * Rename a group, or change what its projects share. Body: subset of { name, description, was }.
 * `was.description` is the text the edit started from: 409, and nothing saved, when it is another one by now (#card1673).
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ name?: unknown; description?: unknown; was?: { description?: string | null } | null }>(req, { name: 1, description: 1, was: 1 });
  const wrong = notText(b, "name", "description") ?? wrongWas(b.was, "description"); if (wrong) return wrong;
  const patch: { name?: string; description?: string | null } = {};
  if (b.name !== undefined) {
    if (typeof b.name !== "string" || !b.name.trim()) return fail("name cannot be empty");
    patch.name = b.name.trim();
  }
  if (b.description !== undefined) {
    const text = cleanText(b.description);
    patch.description = text.trim() ? text : null;
  }
  const long = tooLong("The name", patch.name, 200) ?? tooLong("The text", patch.description, MAX_GROUP_TEXT); if (long) return long;
  const was = b.was?.description;
  try {
    const g = await (await getStore()).updateGroup(id, patch, was != null ? { description: was } : undefined);
    return g ? json(g) : fail("group not found", 404);
  } catch (e) {
    if (isStaleDoc(e)) return fail("This text has changed. Keep your text and open the latest version.", 409);
    throw e;
  }
}

/** Delete a group — its member projects are detached (never deleted), not the projects. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteGroup(id))) return fail("There is no such group. Nothing was deleted.", 404);
  return json({ ok: true });
}
