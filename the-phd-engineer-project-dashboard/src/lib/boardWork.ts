import "server-only";
import type { DataStore, BoardInfo, CardInfo, FullBoard } from "@/lib/store/types";
import { countLanes, doneLane, isOpen, type LaneCount } from "@/lib/boardLanes";
import { plural } from "@/lib/fmt";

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
  /** With an app: the open cards that name none. They concern the bench itself, or nobody filed them yet. */
  noApp: OpenCard[];
}

/** What is being worked on comes before the backlog: it matters more to whoever starts now. */
export function inHandFirst(cards: readonly OpenCard[]): OpenCard[] {
  const rank = (lane: string) => (/work|progress|doing/i.test(lane) ? 0 : /test|review|uat/i.test(lane) ? 1 : 2);
  return [...cards].sort((a, b) => rank(a.lane) - rank(b.lane));
}

/**
 * The open cards that the list of one app leaves out because they name no app, in one line for Claude.
 * >>> WHY (#card1658): a session in an app was told of that app's cards only. A card that a person had filed without an app
 * was heard of by nobody. >>> The agent says the same from its copy (the-phd-engineer/lib/offlineBrief.mjs). Change both together.
 */
export function noAppLine(cards: readonly OpenCard[]): string | undefined {
  if (!cards.length) return undefined;
  const first = inHandFirst(cards).slice(0, 8), more = cards.length - first.length;
  return `${plural(cards.length, "open card")} ${cards.length === 1 ? "is" : "are"} about the bench itself, or nobody chose ${cards.length === 1 ? "its" : "their"} app yet: `
    + first.map((c) => `#${c.ref ?? c.id}`).join(", ") + (more ? ` and ${more} more (phd_get_board)` : " (phd_get_card)");
}

/**
 * A project's boards, without the cards' descriptions, plus its open work.
 * `app` narrows the OPEN list to one app of a Frappe bench, and `noApp` has the cards that name none; the
 * boards themselves stay whole, because a board is where the entire backlog lives.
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
  const open: OpenCard[] = [], noApp: OpenCard[] = [];
  for (const b of boards) {
    const laneName = new Map(b.columns.map((c) => [c.id, c.title]));
    const order = new Map(b.columns.map((c, i) => [c.id, i]));
    const cards = b.cards
      .filter((c) => isOpen(b.columns, c.columnId) && (!scope || !c.appRef || c.appRef === scope))
      .sort((x, y) => (order.get(x.columnId) ?? 0) - (order.get(y.columnId) ?? 0) || x.position - y.position);
    for (const c of cards) (scope && !c.appRef ? noApp : open).push({ ...c, lane: laneName.get(c.columnId) ?? "", boardId: b.id });
  }
  return {
    boards,
    open,
    tasks: open.filter((c) => c.kind === "task").length,
    bugs: open.filter((c) => c.kind === "bug").length,
    untyped: open.filter((c) => !c.kind).length,
    noApp,
  };
}
