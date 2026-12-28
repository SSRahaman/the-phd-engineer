import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, withBody } from "@/lib/api";

/** Create a column. Body: { boardId, title, color? }. 404 when the board is gone. */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ boardId?: string; title?: string; color?: string }>(req);
  const wrong = notText(body, "boardId", "title", "color"); if (wrong) return wrong;
  if (!body.boardId || !body.title?.trim()) return fail("boardId and title are required");
  try {
    return json(await (await getStore()).createColumn({ boardId: body.boardId, title: body.title.slice(0, 120), color: body.color ?? null }), 201);
  } catch (e) {
    if (/FOREIGN KEY constraint failed: board_columns/.test(String(e))) return fail("This board was deleted, so the lane was not saved.", 404);
    throw e;
  }
}
