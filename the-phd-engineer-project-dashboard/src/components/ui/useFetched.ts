"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { LIMIT_MS } from "@/components/board/api";
import { noAnswer } from "@/lib/liveConnection";
import { mayBeWriting, useLive } from "@/lib/useLive";

/** The last request did not work. Goes as it is into `LoadFailed`. */
export interface Failed {
  /** What is on the screen was loaded before. */
  stale: boolean;
  /** The server's answer, or 0 when nobody answered. */
  status: number;
  /** It is being asked again. */
  busy: boolean;
  onRetry: () => void;
}
interface Answer<T> { url: string; turn: number; data: T | null; status: number | null }

/**
 * GET `url` as JSON and keep the answer.
 *
 * `data` is `undefined` until the answer for THIS url is in, and `null` when nothing could be loaded.
 * The answer remembers which url it is for, so a slow reply for the url you just left is never
 * shown under the one you just asked for — and nothing has to be cleared on the way in.
 * `reload()` asks again and keeps what is on screen until the new answer lands.
 *
 * >>> RULE: `failed` has to be shown (`LoadFailed`). `data ?? []` alone says "nothing here" of a request
 * that did not work (#card1370). What was loaded before stays, and `failed.stale` says that it may be old.
 * >>> RULE: it reads again by itself only when the connection was gone, once. An ordinary return to the page
 * reads nothing: that is `useLive` in the component, because each read is billed. A list is not changed under
 * an open editor. That read is owed, and made when the editor is closed.
 */
export function useFetched<T>(url: string | null): {
  data: T | null | undefined;
  failed: Failed | null;
  reload: () => void;
  setData: (next: T | ((prev: T | null) => T)) => void;
} {
  const [state, setState] = useState<Answer<T> | null>(null);
  const [turn, setTurn] = useState(0);
  const owed = useRef(false);
  const now = state && state.url === url ? state : null;

  useEffect(() => {
    if (!url) return;
    let alive = true;
    fetch(url, { signal: AbortSignal.timeout(LIMIT_MS) })
      .then(async (r) => (r.ok ? { data: (await r.json()) as T, status: null } : { data: null, status: r.status }))
      .catch(() => ({ data: null, status: 0 }))
      .then(({ data, status }) => {
        if (!alive) return;
        if (status === 0) noAnswer();
        setState((old) => ({ url, turn, status, data: status === null ? data : old?.url === url ? old.data : null }));
      });
    return () => { alive = false; };
  }, [url, turn]);

  const reload = useCallback(() => { owed.current = false; setTurn((n) => n + 1); }, []);
  useLive({}, (ev) => {
    if (ev.action !== "resync" || !(ev.lost || owed.current)) return;
    // Nothing is on the screen yet: no editor can stand in it.
    if (now?.data != null && mayBeWriting()) owed.current = true; else reload();
  });
  useEffect(() => { if (owed.current && !mayBeWriting()) reload(); });

  const setData = useCallback((next: T | ((prev: T | null) => T)) => {
    if (!url) return;
    setState((s) => {
      const prev = s && s.url === url ? s.data : null;
      return { url, turn: s?.turn ?? 0, status: null, data: typeof next === "function" ? (next as (p: T | null) => T)(prev) : next };
    });
  }, [url]);

  return {
    data: now ? now.data : undefined,
    failed: now && now.status !== null ? { stale: now.data !== null, status: now.status, busy: now.turn !== turn, onRetry: reload } : null,
    reload, setData,
  };
}
