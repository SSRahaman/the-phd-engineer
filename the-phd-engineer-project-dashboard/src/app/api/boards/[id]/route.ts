import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { doneBy, json, fail, guard, readJson, notText, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A board with its lanes, its cards and the per-lane `counts` (total, tasks, bugs).
 *
 * Cards are the only unit of work: each carries `kind` ("task" | "bug" | null) and `appRef` —
 * which app of a Frappe bench it belongs to (null = the project itself). Open work excludes UAT
 * and the last lane (`lib/boardLanes`).
 *
 * >>> RULE: with `list` the cards come without their descriptions, and without `counts`. The board
 * screen and `phd_get_board` ask this way, and read one description when a card is opened
 * (`/api/cards/{id}/text`). A tab from before 24 Dec 2026 asks without it and gets the whole cards.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const board = new URL(req.url).searchParams.has("list") ? await store.getBoardInfo(id) : await getBoardView(store, id);
  return board ? json(board) : fail("board not found", 404);
}

/**
 * Rename a board. Body: `{ title }`.
 * >>> WHY this exists: a board is auto-created as `<project name> board`, and a project rename
 * now carries its title along (#bug20). Without a rename of its own, a title that drifted (or
 * that someone simply wants different) could only be corrected in the database.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ title?: string }>(req, { title: 1 });
  const wrong = notText(b, "title"); if (wrong) return wrong;
  const title = (b.title ?? "").trim();
  if (!title) return fail("title is required");
  const long = tooLong("The title", title, 200); if (long) return long;
  const board = await (await getStore()).updateBoard(id, { title });
  return board ? json(board) : fail("board not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteBoard(id, doneBy(req)))) return fail("There is no such board. Nothing was deleted.", 404);
  return json({ ok: true });
}
