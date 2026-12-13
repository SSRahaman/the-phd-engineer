import { getStore } from "@/lib/store";
import { getBoardView } from "@/lib/boardWork";
import { json, fail, guard, readJson } from "@/lib/api";

/**
 * List boards (optionally ?projectId=), each with its per-lane `counts` (total, tasks, bugs) and
 * `open` — how many cards are not in the last lane yet, the one question this list answers.
 */
export async function GET(req: Request) {
  const store = await getStore();
  const projectId = new URL(req.url).searchParams.get("projectId") || undefined;
  const boards = await store.listBoards(projectId);
  return json(await Promise.all(boards.map(async (b) => {
    const full = await getBoardView(store, b.id).catch(() => null);
    const counts = full?.counts ?? [];
    const done = counts.length > 1 ? counts[counts.length - 1].total : 0;
    const cards = full?.cards.length ?? 0;
    return { ...b, counts, cards, open: cards - done };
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
