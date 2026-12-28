import { getStore } from "@/lib/store";
import { countLanes, isOpen } from "@/lib/boardLanes";
import { json, fail, guard, projectGone, notText, readJson, withBody, tooLong } from "@/lib/api";

/**
 * List boards (optionally ?projectId=), each with its per-lane `counts` (total, tasks, bugs) and
 * `open` and `cards` count active work. Per-lane totals still include review and history.
 */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  const boards = await store.listBoards(projectId);
  return json(await Promise.all(boards.map(async (b) => {
    const full = await store.getBoardInfo(b.id).catch(() => null);
    const counts = full ? countLanes(full.columns, full.cards) : [];
    const open = full?.cards.filter((c) => isOpen(full.columns, c.columnId)).length ?? 0;
    return { ...b, counts, cards: open, open };
  })));
}

/** Create a board (seeded with To do / Working on it / Testing / UAT / Done). Body: { title, projectId? }. */
export const POST = (req: Request) => withBody(() => add(req));
async function add(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ title?: string; projectId?: string }>(req, { title: 1, projectId: 1 });
  const wrong = notText(body, "title", "projectId"); if (wrong) return wrong;
  if (!body.title?.trim()) return fail("title is required");
  const long = tooLong("The title", body.title, 200); if (long) return long;
  const gone = body.projectId ? await projectGone(body.projectId) : null; if (gone) return gone;
  const board = await (await getStore()).createBoard({ title: body.title, projectId: body.projectId || null });
  return json(board, 201);
}
