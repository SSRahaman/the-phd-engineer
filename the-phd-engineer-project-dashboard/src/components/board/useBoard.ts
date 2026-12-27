"use client";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { isOpen } from "@/lib/boardLanes";
import { useLive } from "@/lib/useLive";
import { boardStore, type BoardStore } from "./boardStore";
import type { BoardData } from "./model";

/*
  >>> WHY a board outlives its page: on the browser's Back, Next shows the last answer that page got once more, however
  much has changed since. Cards moved on that visit stood in their old lanes again (#card1371). `initial` is then the
  very same object, and by it the board of that visit is found: with the moves, and it asks once for what is new.
  A page opened by a link comes with a new answer, and gets a new board.
  >>> RULE: the board is kept under EACH answer, not only the first. A project's page reads itself again when its reader
  comes back to the tab, and Back then brings that newer one.
*/
const boards = new WeakMap<BoardData, BoardStore>();

/**
 * The board's data, kept current. What is shown, and which answer counts, is in boardStore.ts.
 *
 * >>> Never polled: the board re-reads itself when its reader comes back to the tab and, with live
 * updates on, when the feed reports a change to cards or boards (events for another project are
 * filtered out by the hook).
 * >>> Re-read on every connection. A change between server render and first subscription,
 * or while the tab was hidden, would otherwise be missed until the next card changed.
 */
export function useBoard(initial: BoardData) {
  const [store] = useState(() => boards.get(initial) ?? boardStore(initial));
  useEffect(() => { boards.set(initial, store); }, [initial, store]);
  const { board, loading, failed } = useSyncExternalStore(store.subscribe, store.state, store.state);
  const openCards = useMemo(() => board.cards.filter(c => isOpen(board.columns, c.columnId)), [board]);
  useLive({ areas: ["cards", "boards"], projectId: initial.projectId }, store.schedule);
  const { reload, move, hold, release } = store;
  return { board, openCards, loading, failed, reload, move, hold, release };
}
