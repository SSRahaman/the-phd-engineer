import "server-only";
import type { DataStore, Board, BoardColumn, Card } from "@/lib/store/types";
import { laneForItem, countLanes } from "@/lib/boardLanes";

/**
 * A board WITH the work mirrored onto it — the one definition of "what is on this board".
 *
 * >>> WHY this exists (user directive: "when claude fetch the boards, it return the bugs cards and
 * task cards as well"): a board's lanes also show the project's OPEN tasks, bugs and improvements,
 * so a reader that only looks at `cards` under-reports it. That mirroring was written out by hand
 * in the board route AND again in the board page, and the third reader — `phd_project_context`,
 * the FIRST call an AI makes — never got it at all, so the one response that is supposed to say
 * "here is everything" showed a board with the tasks and bugs missing. One function now answers it
 * for every caller; add a reader, call this, never re-derive it.
 *
 * >>> `allApps` is deliberate. On a Frappe bench an unscoped item list means "the bench's own
 * items only", so an item filed under an app would silently vanish from the board. The board is
 * where the whole backlog lives, so it takes every app's — each one carrying its `appRef`.
 */

/** A task/bug/improvement as it rides on a board: enough to render and to act on, nothing more. */
export interface BoardWorkItem {
  id: string;
  ref: string;
  kind: "task" | "issue" | "improvement";
  title: string;
  body: string | null;
  dirRef: string | null;
  /** Which app of a Frappe bench this work is in (null = the bench itself). */
  appRef: string | null;
  /** The lane it sits in, ALREADY resolved — never a lane that no longer exists. */
  columnId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Per-column totals that ALREADY include the mirrored items — the authoritative answer. */
export interface BoardLaneCount { columnId: string; title: string; cards: number; items: number; total: number }

export type BoardWithWork = Board & {
  columns: BoardColumn[];
  cards: Card[];
  /** The project's open tasks/bugs/improvements, each in its lane. */
  items: BoardWorkItem[];
  counts: BoardLaneCount[];
};

/**
 * The project's OPEN work, in the shape a board renders it — each item's lane resolved against
 * THIS board's columns, so nothing can point at a lane that is gone.
 */
export async function boardWorkItems(
  store: DataStore,
  projectId: string | null,
  columns: BoardColumn[],
): Promise<BoardWorkItem[]> {
  if (!projectId) return [];
  const items = await store.listProjectItems(projectId, { allApps: true }).catch(() => []);
  return items
    .filter((i) => i.status === "open")
    .map((i) => ({
      id: i.id, ref: i.ref, kind: i.kind, title: i.title, body: i.body,
      dirRef: i.dirRef, appRef: i.appRef ?? null, columnId: laneForItem(columns, i.columnId),
      createdAt: i.createdAt, updatedAt: i.updatedAt,
    }));
}

/** One board, complete: its columns, cards, mirrored open work per lane, and per-lane totals. */
export async function getBoardWithWork(store: DataStore, boardId: string): Promise<BoardWithWork | null> {
  const board = await store.getBoard(boardId);
  if (!board) return null;
  const items = await boardWorkItems(store, board.projectId, board.columns);
  return { ...board, items, counts: countLanes(board.columns, board.cards, items) };
}
