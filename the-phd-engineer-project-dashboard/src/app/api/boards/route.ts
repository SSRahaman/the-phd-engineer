import { getStore } from "@/lib/store";
import { isOpen } from "@/lib/boardLanes";
import { getBoardView } from "@/lib/boardWork";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * List boards (optionally ?projectId=), each with its per-lane `counts` (total, tasks, bugs) and
 * `open` and `cards` count active work. Per-lane totals still include review and history.
 */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  const boards = await store.listBoards(projectId);
  return json(await Promise.all(boards.map(async (b) => {
    const full = await getBoardView(store, b.id).catch(() => null);
    const counts = full?.counts ?? [];
    const open = full?.cards.filter((c) => isOpen(full.columns, c.columnId)).length ?? 0;
    return { ...b, counts, cards: open, open };
  })));
}

/** Create a board (seeded with To do / Working on it / Testing / UAT / Done). Body: { title, projectId? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ title?: string; projectId?: string }>(req);
  if (!body.title) return fail("title is required");
  const board = await (await getStore()).createBoard({ title: body.title.slice(0, 200), projectId: body.projectId ?? null });
  return json(board, 201);
}
