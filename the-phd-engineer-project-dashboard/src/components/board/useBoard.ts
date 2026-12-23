"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isOpen } from "@/lib/boardLanes";
import { useLive } from "@/lib/useLive";
import { LIMIT_MS } from "./api";
import type { BoardData } from "./model";

/**
 * The board's data, kept current.
 *
 * >>> Never polled: the board re-reads itself when its reader comes back to the tab and, with live
 * updates on, when the feed reports a change to cards or boards (events for another project are
 * filtered out by the hook). A burst of events — one move publishes two or three — becomes ONE request.
 * >>> A reload never lands in the middle of a drag: `hold()` defers it until `release()`, so the
 * card under the pointer cannot jump.
 * >>> Responses are applied in order: a slow, older response never overwrites a newer one.
 * >>> Re-read on every connection. A change between server render and first subscription,
 * or while the tab was hidden, would otherwise be missed until the next card changed.
 */
export function useBoard(initial: BoardData) {
  const [board, setBoard] = useState<BoardData>(initial);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const openCards = useMemo(() => board.cards.filter(c => isOpen(board.columns, c.columnId)), [board]);
  const seq = useRef(0);
  const held = useRef(false);
  const wanted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    if (held.current) { wanted.current = true; return; }
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${initial.id}?list=1`, { cache: "no-store", signal: AbortSignal.timeout(LIMIT_MS) });
      if (!res.ok) throw new Error("Board unavailable");
      const next: BoardData = await res.json();
      if (mine !== seq.current) return;
      if (held.current) { wanted.current = true; return; }
      setBoard(next);
      setFailed(false);
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [initial.id]);

  const schedule = useCallback(() => {
    if (held.current) { wanted.current = true; return; }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 150);
  }, [reload]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useLive({ areas: ["cards", "boards"], projectId: initial.projectId }, schedule);

  const hold = useCallback(() => { held.current = true; }, []);
  const release = useCallback(() => {
    held.current = false;
    if (wanted.current) { wanted.current = false; schedule(); }
  }, [schedule]);

  return { board, openCards, setBoard, loading, failed, reload, hold, release };
}
