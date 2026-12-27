"use client";
import { useCallback, useEffect, useState } from "react";
import { LIMIT_MS } from "@/components/board/api";
import { noAnswer, refused } from "@/lib/liveConnection";
import { onceFree, useLive } from "@/lib/useLive";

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
/** Several lists that are one part of the page: one message, and one button for all that failed. */
export function anyFailed(...lists: { failed: Failed | null }[]): Failed | null {
  const failed = lists.flatMap((l) => l.failed ?? []);
  const first = failed.find((f) => !f.stale) ?? failed[0];
  return first ? { ...first, busy: failed.some((f) => f.busy), onRetry: () => { for (const f of failed) f.onRetry(); } } : null;
}

/**
 * `status` says why there is no answer, as in `Failed`, and `error` what the server said about it. When nobody answered, the server is looked for, and a sign-in that has ended is said (lib/liveConnection.ts).
 * `unwanted`: the caller gave this question up itself, so that nobody answered says nothing about the server.
 */
export async function getJson<T>(url: string, cache?: RequestCache, unwanted?: AbortSignal): Promise<{ data: T; status: null; error?: undefined } | { data: null; status: number; error: string | null }> {
  const line = new AbortController();
  // Only until the answer begins: a long list on a slow line takes its time to arrive.
  const limit = setTimeout(() => line.abort(), LIMIT_MS);
  unwanted?.addEventListener("abort", () => line.abort());
  try {
    const r = await fetch(url, { cache, signal: line.signal }).finally(() => clearTimeout(limit));
    if (r.status === 401) refused();
    if (r.ok) return { data: (await r.json()) as T, status: null };
    return { data: null, status: r.status, error: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? null };
  } catch {
    if (!unwanted?.aborted) noAnswer();
    return { data: null, status: 0, error: null };
  }
}

interface Answer<T> { url: string; turn: number; data: T | null; status: number | null }

/**
 * GET `url` as JSON and keep the answer.
 *
 * `data` is `undefined` until the answer for THIS url is in, and `null` when nothing could be loaded.
 * The answer remembers which url it is for, so a slow reply for the url you just left is never
 * shown under the one you just asked for — and nothing has to be cleared on the way in.
 * `reload()` asks again and keeps what is on screen until the new answer lands.
 * `first` is what the server has rendered already: it is shown, and nothing is asked for until `reload()`.
 *
 * >>> RULE: `failed` has to be shown (`LoadFailed`). `data ?? []` alone says "nothing here" of a request
 * that did not work (#card1370). What was loaded before stays, and `failed.stale` says that it may be old.
 * >>> RULE: it reads again by itself only when the connection was gone, once. An ordinary return to the page
 * reads nothing: that is `useLive` in the component, because each read is billed. A list is not changed under
 * an open editor. That read is owed, and made as soon as nobody may be writing.
 */
export function useFetched<T>(url: string | null, first?: T): {
  data: T | null | undefined;
  failed: Failed | null;
  reload: () => void;
  setData: (next: T | ((prev: T | null) => T)) => void;
} {
  const given = first !== undefined;
  const [state, setState] = useState<Answer<T> | null>(url && given ? { url, turn: 0, data: first, status: null } : null);
  const [turn, setTurn] = useState(0);
  const [owed, setOwed] = useState<string | null>(null);      // the url whose read was held back
  const now = state && state.url === url ? state : null;

  useEffect(() => {
    if (!url || (given && turn === 0)) return;
    let alive = true;
    void getJson<T>(url).then(({ data, status }) => {
      if (alive) setState((old) => ({ url, turn, status, data: status === null ? data : old?.url === url ? old.data : null }));
    });
    return () => { alive = false; };
  }, [url, turn, given]);

  const reload = useCallback(() => { setOwed(null); setTurn((n) => n + 1); }, []);
  useLive({}, (ev) => {
    if (ev.action !== "resync" || !ev.lost) return;
    // Nothing is on the screen yet: no editor can stand in it.
    if (now?.data != null) setOwed(url); else reload();
  });
  useEffect(() => (owed && owed === url ? onceFree(reload) : undefined), [owed, url, reload]);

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
