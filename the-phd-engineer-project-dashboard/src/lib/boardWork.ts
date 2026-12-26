import "server-only";
import type { DataStore, BoardInfo, CardInfo, FullBoard } from "@/lib/store/types";
import { countLanes, doneLane, isOpen, type LaneCount } from "@/lib/boardLanes";

/**
 * What is still open in a project, and how many cards each lane holds, for every reader.
 *
 * >>> WHY one place: the board page, the board API, the project context (the FIRST call an AI makes)
 * and the briefing each used to work this out themselves, and they disagreed — one of them showed a
 * board with half its work missing. A new reader calls this, or `countLanes` and `isOpen` on cards it has.
 * >>> A screen that draws the cards asks `store.getBoardInfo`. `getBoardView` is for an answer that
 * holds the descriptions too, and on a large board those are most of it.
 */

export type BoardView = FullBoard & { counts: LaneCount[] };

/** One board, complete: lanes, cards, and per-lane totals. */
export async function getBoardView(store: DataStore, boardId: string, opts?: { keep?: true }): Promise<BoardView | null> {
  const board = await store.getBoard(boardId, opts);
  if (!board) return null;
  return { ...board, counts: countLanes(board.columns, board.cards) };
}

/** A card that still needs work, with the name of the lane it is in. */
export type OpenCard = CardInfo & { lane: string; boardId: string };

export interface OpenWork<B extends BoardInfo = BoardInfo> {
  boards: B[];
  /** Active cards outside UAT and Done, oldest lane first. */
  open: OpenCard[];
  tasks: number;
  bugs: number;
  untyped: number;
}

/**
 * A project's boards, without the cards' descriptions, plus its open work.
 * `app` narrows the OPEN list to one app of a Frappe bench; the boards themselves stay whole,
 * because a board is where the entire backlog lives.
 */
export async function projectWork(store: DataStore, projectId: string, app?: string | null): Promise<OpenWork> {
  const list = await store.listBoards(projectId);
  const boards = (await Promise.all(list.map((b) => store.getBoardInfo(b.id)))).filter((b) => b !== null);
  return openWork(boards, app);
}

/**
 * The same, with no finished cards on the boards: what is open and what waits in UAT.
 * >>> WHY: finished cards are most of an old board, and Firestore bills each one read. A reader that
 * shows none of them asks here.
 */
export async function currentWork(store: DataStore, projectId: string, app?: string | null): Promise<OpenWork> {
  const list = await store.listBoards(projectId);
  const unfinished = (columns: BoardInfo["columns"]) => columns.filter((c) => c.id !== doneLane(columns)?.id);
  const boards = (await Promise.all(list.map((b) => store.getBoardInfo(b.id, unfinished)))).filter((b) => b !== null);
  return openWork(boards, app);
}

/** The open cards of boards that are already read. */
export function openWork<B extends BoardInfo>(boards: B[], app?: string | null): OpenWork<B> {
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
