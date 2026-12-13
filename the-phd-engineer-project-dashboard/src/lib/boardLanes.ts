import type { BoardColumn } from "@/lib/store/types";

/*
  Where work sits on a board — the PURE half of `lib/boardWork`, with no store and no
  `server-only`, so it can be reasoned about (and tested) on its own.

  >>> WHY it is separate: deciding which lane a task or bug belongs in has three edge cases that
  are easy to get wrong and invisible when they are — an item with no lane yet, an item whose lane
  was deleted, and a board with no backlog lane at all. Each of those silently makes work vanish
  from the board, which is the exact failure this feature exists to end.
*/

/** The backlog lane, by title — the same test the board has always used to find "To do". */
export const isBacklogLane = (title: string) => /to ?do|backlog/i.test(title);

/**
 * The lane an item actually appears in.
 *
 * >>> An item's `columnId` is a plain string with no foreign key (a lane can be deleted while its
 * items must survive), so it can point at a lane that is gone. Both that and "never moved" resolve
 * to the BACKLOG — work always lands somewhere visible, never nowhere.
 *
 * Returns null only when the board genuinely has no backlog lane; callers show those items in the
 * first lane rather than dropping them.
 */
export function laneForItem(columns: BoardColumn[], columnId: string | null | undefined): string | null {
  if (columnId && columns.some((c) => c.id === columnId)) return columnId;
  const backlog = columns.find((c) => isBacklogLane(c.title));
  return backlog?.id ?? columns[0]?.id ?? null;
}

/** Per-lane totals — cards and mirrored items together, the one authoritative count. */
export function countLanes<C extends { columnId: string }, I extends { columnId: string | null }>(
  columns: BoardColumn[],
  cards: C[],
  items: I[],
): { columnId: string; title: string; cards: number; items: number; total: number }[] {
  return columns.map((c) => {
    const inLane = cards.filter((k) => k.columnId === c.id).length;
    const itemsHere = items.filter((i) => i.columnId === c.id).length;
    return { columnId: c.id, title: c.title, cards: inLane, items: itemsHere, total: inLane + itemsHere };
  });
}
