"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLive } from "@/lib/useLive";
import { getJson, type Failed } from "../ui/useFetched";

/**
 * One list of the Access page (GET `url`), kept current.
 *
 * >>> Never polled: the list is read again when the person comes back to the page. With live updates
 * on, every change to access publishes an `access` event, so a token revoked on another device shows
 * up here without a reload. A burst of events becomes one request, and a slow older answer never
 * overwrites a newer one.
 * >>> A failed reload keeps what is on screen and says so — an empty list would read as
 * "nothing has access", which is the one thing this page must never get wrong.
 */
export function useAccessList<T>(url: string): { data: T | null; failed: Failed | null; loaded: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | null; status: number | null; busy: boolean; loaded: boolean }>({ data: null, status: null, busy: false, loaded: false });
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const since = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const { data, status } = await getJson<T>(url, "no-store");
    if (mine !== seq.current) return;
    setState((s) => ({ data: status === null ? data : s.data, status, busy: false, loaded: true }));
  }, [url]);

  useEffect(() => {
    since.current = performance.now();
    void load();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  const onLive = useCallback((ev: { action: string; lost?: boolean }) => {
    // The feed says "re-read" each time it connects; right after the first load that is not news, unless the connection was gone.
    if (ev.action === "resync" && !ev.lost && performance.now() - since.current < 3000) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 200);
  }, [load]);
  useLive({ areas: ["access"] }, onLive);

  // >>> WHY also on focus: someone joining by invitation publishes no event, and that is exactly
  // when an owner comes back to this tab to look ("did they get in?"). Returning to the tab re-reads.
  useEffect(() => {
    const onFocus = () => onLive({ action: "focus" });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [onLive]);

  const reload = useCallback(() => { setState((s) => ({ ...s, busy: true })); void load(); }, [load]);
  const { data, status, busy, loaded } = state;
  return { data, loaded, reload, failed: status === null ? null : { stale: data !== null, status, busy, onRetry: reload } };
}
