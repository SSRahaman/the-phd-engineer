import type { BoardColumn, CardKind } from "@/lib/store/types";

/*
  Where work sits on a board — the PURE half of `lib/boardWork`, with no store and no
  `server-only`, so it can be reasoned about (and tested) on its own.

  >>> RULE: cards are the only unit of work, and "open" has ONE definition used by the home page,
  the briefing, the project context and the board itself: UAT awaits human review and the last lane
  holds finished work. Neither contributes to open work. No status column, no second list. Change the rule here and nowhere else.
*/

/** The backlog lane, by title — where new work lands when the caller names no lane. */
export const isBacklogLane = (title: string) => /to ?do|backlog/i.test(title);

/** The lane new work goes into: the backlog by title, else the first lane. */
export function backlogLane(columns: BoardColumn[]): BoardColumn | null {
  return columns.find((c) => isBacklogLane(c.title)) ?? columns[0] ?? null;
}

/** UAT keeps its role through renames. Older boards may only have the original title. */
const isReview = (lane: BoardColumn | undefined): boolean => (lane?.kind ?? lane?.title.trim().toLowerCase()) === "uat";

/**
 * The lane that means "finished" — the LAST one.
 * >>> A board with a single lane has no "done": everything on it is still open. Without this a
 * fresh one-lane board would report all of its work as finished. Nor has a board that ends with its
 * review lane: the cards there wait for a person.
 */
export function doneLane(columns: BoardColumn[]): BoardColumn | null {
  const last = columns[columns.length - 1];
  return columns.length > 1 && !isReview(last) ? last : null;
}

export function isOpen(columns: BoardColumn[], columnId: string): boolean {
  return doneLane(columns)?.id !== columnId && !isReview(columns.find((c) => c.id === columnId));
}

/**
 * Cards in the order Claude should read them: what is being worked on or tested, the backlog, what waits
 * for a person, what is finished. The order inside a lane stays.
 * >>> WHY: an answer to a model is cut at the end, and a large board is mostly finished cards.
 */
export function activeFirst<C extends { columnId: string }>(columns: BoardColumn[], cards: C[]): C[] {
  const group = (c: BoardColumn) => (!isOpen(columns, c.id) ? 2 : isBacklogLane(c.title) ? 1 : 0);
  const rank = new Map(columns.map((c, i) => [c.id, group(c) * columns.length + i]));
  return [...cards].sort((a, b) => (rank.get(a.columnId) ?? 0) - (rank.get(b.columnId) ?? 0));
}

/** What Accept writes on a card when the person wrote nothing. */
export const ACCEPTED = "<p>Accepted.</p>";

export interface LaneCount { columnId: string; title: string; total: number; tasks: number; bugs: number }

/** Per-lane totals, with how many of them are tagged task / bug. */
export function countLanes<C extends { columnId: string; kind?: CardKind | null }>(columns: BoardColumn[], cards: C[]): LaneCount[] {
  return columns.map((c) => {
    const here = cards.filter((k) => k.columnId === c.id);
    return {
      columnId: c.id,
      title: c.title,
      total: here.length,
      tasks: here.filter((k) => k.kind === "task").length,
      bugs: here.filter((k) => k.kind === "bug").length,
    };
  });
}
