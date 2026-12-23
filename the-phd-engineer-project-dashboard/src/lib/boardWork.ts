import "server-only";
import type { DataStore, Card, FullBoard } from "@/lib/store/types";
import { countLanes, doneLane, isOpen, type LaneCount } from "@/lib/boardLanes";

/**
 * Boards as every reader sees them — the one place "what is on this board" and "what is still
 * open in this project" are answered.
 *
 * >>> WHY one function for every caller: the board page, the board API, the project context (the
 * FIRST call an AI makes) and the briefing each used to derive this themselves, and they
 * disagreed — one of them showed a board with half its work missing. Add a reader, call this.
 */

export type BoardView = FullBoard & { counts: LaneCount[] };

/** One board, complete: lanes, cards, and per-lane totals. */
export async function getBoardView(store: DataStore, boardId: string): Promise<BoardView | null> {
  const board = await store.getBoard(boardId);
  if (!board) return null;
  return { ...board, counts: countLanes(board.columns, board.cards) };
}

/** A card that still needs work, with the name of the lane it is in. */
export type OpenCard = Card & { lane: string; boardId: string };

export interface OpenWork<B extends FullBoard = BoardView> {
  boards: B[];
  /** Active cards outside UAT and Done, oldest lane first. */
  open: OpenCard[];
  tasks: number;
  bugs: number;
  untyped: number;
}

/**
 * A project's boards plus its open work.
 * `app` narrows the OPEN list to one app of a Frappe bench; the boards themselves stay whole,
 * because a board is where the entire backlog lives.
 */
export async function projectWork(store: DataStore, projectId: string, app?: string | null): Promise<OpenWork> {
  const list = await store.listBoards(projectId);
  const boards = (await Promise.all(list.map((b) => getBoardView(store, b.id)))).filter((b) => b !== null);
  return openWork(boards, app);
}

/**
 * The same, with no finished cards on the boards: what is open and what waits in UAT.
 * >>> WHY: finished cards are most of an old board, and Firestore bills each one read. A reader that
 * shows none of them asks here. The boards carry no `counts`, because the last lane was not read.
 */
export async function currentWork(store: DataStore, projectId: string, app?: string | null): Promise<OpenWork<FullBoard>> {
  const list = await store.listBoards(projectId);
  const unfinished = (columns: FullBoard["columns"]) => columns.filter((c) => c.id !== doneLane(columns)?.id);
  const boards = (await Promise.all(list.map((b) => store.getBoard(b.id, unfinished)))).filter((b) => b !== null);
  return openWork(boards, app);
}

/** The open cards of boards that are already read. */
export function openWork<B extends FullBoard>(boards: B[], app?: string | null): OpenWork<B> {
  const scope = app?.trim() || null;
  const open: OpenCard[] = [];
  for (const b of boards) {
    const laneName = new Map(b.columns.map((c) => [c.id, c.title]));
    const order = new Map(b.columns.map((c, i) => [c.id, i]));
    const cards = b.cards
      .filter((c) => isOpen(b.columns, c.columnId) && (!scope || c.appRef === scope))
      .sort((x, y) => (order.get(x.columnId) ?? 0) - (order.get(y.columnId) ?? 0) || x.position - y.position);
    for (const c of cards) open.push({ ...c, lane: laneName.get(c.columnId) ?? "", boardId: b.id });
  }
  return {
    boards,
    open,
    tasks: open.filter((c) => c.kind === "task").length,
    bugs: open.filter((c) => c.kind === "bug").length,
    untyped: open.filter((c) => !c.kind).length,
  };
}
