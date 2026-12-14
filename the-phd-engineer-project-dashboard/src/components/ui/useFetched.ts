"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * GET `url` as JSON and keep the answer.
 *
 * `data` is `undefined` until the answer for THIS url is in, and `null` when the request failed.
 * The answer remembers which url it is for, so a slow reply for the url you just left is never
 * shown under the one you just asked for — and nothing has to be cleared on the way in.
 * `reload()` asks again and keeps what is on screen until the new answer lands.
 */
export function useFetched<T>(url: string | null): {
  data: T | null | undefined;
  reload: () => void;
  setData: (next: T | ((prev: T | null) => T)) => void;
} {
  const [state, setState] = useState<{ url: string; data: T | null } | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
      .then((data) => { if (alive) setState({ url, data }); })
      .catch(() => { if (alive) setState({ url, data: null }); });
    return () => { alive = false; };
  }, [url, turn]);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  const setData = useCallback((next: T | ((prev: T | null) => T)) => {
    if (!url) return;
    setState((s) => {
      const prev = s && s.url === url ? s.data : null;
      return { url, data: typeof next === "function" ? (next as (p: T | null) => T)(prev) : next };
    });
  }, [url]);
  return { data: state && state.url === url ? state.data : undefined, reload, setData };
}
