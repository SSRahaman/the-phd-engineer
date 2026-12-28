import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, notText, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Rename a column. Body: { title }. */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const body = await readJson<{ title?: string; color?: unknown }>(req, { title: 1, color: 1 });
  if (body.color !== undefined) return fail("A lane keeps its colour: only its title can be changed. Nothing was saved.");
  const wrong = notText(body, "title"); if (wrong) return wrong;
  if (!body.title?.trim()) return fail("title is required");
  const long = tooLong("The title", body.title, 120); if (long) return long;
  const lane = await (await getStore()).renameColumn(id, body.title);
  return lane ? json({ ok: true }) : fail("lane not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteColumn(id, doneBy(req)))) return fail("There is no such lane. Nothing was deleted.", 404);
  return json({ ok: true });
}
