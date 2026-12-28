import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, withBody, tooLong } from "@/lib/api";

/** Create a column. Body: { boardId, title, color? }. 404 when the board is gone. */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ boardId?: string; title?: string; color?: string }>(req, { boardId: 1, title: 1, color: 1 });
  const wrong = notText(body, "boardId", "title", "color"); if (wrong) return wrong;
  if (!body.boardId || !body.title?.trim()) return fail("boardId and title are required");
  const long = tooLong("The title", body.title, 120) ?? tooLong("The colour", body.color, 40); if (long) return long;
  try {
    return json(await (await getStore()).createColumn({ boardId: body.boardId, title: body.title, color: body.color ?? null }), 201);
  } catch (e) {
    if (/FOREIGN KEY constraint failed: board_columns/.test(String(e))) return fail("This board was deleted, so the lane was not saved.", 404);
    throw e;
  }
}
