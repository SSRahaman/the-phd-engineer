import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A board with its lanes, its cards and the per-lane `counts` (total, tasks, bugs).
 *
 * Cards are the only unit of work: each carries `kind` ("task" | "bug" | null) and `appRef` —
 * which app of a Frappe bench it belongs to (null = the project itself). A card is OPEN while it
 * is not in the last lane (`lib/boardLanes`).
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const board = await getBoardView(await getStore(), id);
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
