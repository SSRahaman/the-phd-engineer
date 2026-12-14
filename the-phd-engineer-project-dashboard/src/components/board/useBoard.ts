"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLive, type LiveEvent } from "@/lib/useLive";
import type { BoardData } from "./model";

/**
 * The board's data, kept current.
 *
 * >>> Live, not polled: the board re-reads itself when the feed reports a change to cards or
 * boards (events for another project are filtered out by the hook). A burst of events — one move
 * publishes two or three — becomes ONE request.
 * >>> A reload never lands in the middle of a drag: `hold()` defers it until `release()`, so the
 * card under the pointer cannot jump.
 * >>> Responses are applied in order: a slow, older response never overwrites a newer one.
 * >>> The feed says "re-read everything" each time it connects. Right after the page was rendered
 * on the server that is not news, so the first few seconds ignore it; a later reconnect is obeyed.
 */
export function useBoard(initial: BoardData) {
  const [board, setBoard] = useState<BoardData>(initial);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const held = useRef(false);
  const wanted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${initial.id}`, { cache: "no-store" });
      if (res.ok && mine === seq.current) setBoard((await res.json()) as BoardData);
    } catch { /* offline: keep what is on screen; the next event or reconnect retries */ }
    if (mine === seq.current) setLoading(false);
  }, [initial.id]);

  const schedule = useCallback(() => {
    if (held.current) { wanted.current = true; return; }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 150);
  }, [reload]);

  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);
  const onLive = useCallback((ev: LiveEvent) => {
    if (ev.action === "resync" && performance.now() - since.current < 3000) return;
    schedule();
  }, [schedule]);
  useLive({ areas: ["cards", "boards"], projectId: initial.projectId }, onLive);

  const hold = useCallback(() => { held.current = true; }, []);
  const release = useCallback(() => {
    held.current = false;
    if (wanted.current) { wanted.current = false; schedule(); }
  }, [schedule]);

  return { board, setBoard, loading, reload, hold, release };
}
