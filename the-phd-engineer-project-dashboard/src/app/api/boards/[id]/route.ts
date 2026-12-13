import { getStore } from "@/lib/store";
import { getBoardWithWork } from "@/lib/boardWork";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Get a board with its columns + cards, PLUS the project's mirrored open tasks/bugs/improvements
 * (`items`, each in its own lane) and the per-lane `counts` that include them — see `lib/boardWork`,
 * the one definition of "what is on this board" for every reader.
 *
 * Every card and every mirrored item carries `appRef` — which app of a Frappe bench it belongs to
 * (null = the bench itself), so a reader never has to guess which `apps/<app>` the work is in.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const board = await getBoardWithWork(await getStore(), id);
  return board ? json(board) : fail("board not found", 404);
}

/**
 * Rename a board. Body: `{ title }`.
 * >>> WHY this exists: a board is auto-created as `<project name> board`, and a project rename
 * now carries its title along (#bug20). Without a rename of its own, a title that drifted (or
 * that someone simply wants different) could only be corrected in the database.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ title?: string }>(req);
  const title = (b.title ?? "").trim();
  if (!title) return fail("title is required");
  const board = await (await getStore()).updateBoard(id, { title: title.slice(0, 200) });
  return board ? json(board) : fail("board not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteBoard(id);
  return json({ ok: true });
}
