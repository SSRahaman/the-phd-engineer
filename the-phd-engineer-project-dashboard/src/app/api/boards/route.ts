import { getStore } from "@/lib/store";
import { getBoardWithWork } from "@/lib/boardWork";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * List boards (optionally ?projectId=), each with its per-lane `counts`.
 *
 * >>> The counts include the mirrored open tasks and bugs, not just cards (`lib/boardWork`) —
 * a list that says "12" when the board shows 17 is worse than saying nothing, and "which board
 * has work waiting on it" is the only question this list exists to answer.
 */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  const boards = await store.listBoards(projectId);
  return json(await Promise.all(boards.map(async (b) => {
    const full = await getBoardWithWork(store, b.id).catch(() => null);
    return { ...b, counts: full?.counts ?? [], cards: full?.cards.length ?? 0, items: full?.items.length ?? 0 };
  })));
}

/** Create a board (seeded with To do / In progress / Done). Body: { title, projectId? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const body = await readJson<{ title?: string; projectId?: string }>(req);
  if (!body.title) return fail("title is required");
  const board = await (await getStore()).createBoard({ title: body.title.slice(0, 200), projectId: body.projectId ?? null });
  return json(board, 201);
}
