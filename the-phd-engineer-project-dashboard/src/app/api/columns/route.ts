import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

/** Create a column. Body: { boardId, title, color? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ boardId?: string; title?: string; color?: string }>(req);
  if (!body.boardId || !body.title) return fail("boardId and title are required");
  const col = await (await getStore()).createColumn({ boardId: body.boardId, title: body.title.slice(0, 120), color: body.color ?? null });
  return json(col, 201);
}
