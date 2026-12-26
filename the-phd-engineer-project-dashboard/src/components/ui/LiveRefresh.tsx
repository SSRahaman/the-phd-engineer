"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { readAgain } from "@/lib/liveConnection";
import { mayBeWriting, useLive } from "@/lib/useLive";

/** The `areas` of every page that was shown. Next keeps a page's answer, so after Back this is the very same list. */
const shown = new WeakSet<object>();

/**
 * Keeps a SERVER-rendered page current: its data is fetched again when the person comes back to the
 * page and, with live updates on, when the feed reports a change in one of `areas` (optionally for
 * one project). Renders nothing.
 *
 * >>> `router.refresh()` re-reads the server components and merges the result into what is on
 * screen — focus, scroll position and anything being typed are left alone.
 * >>> RULE: it is not called while someone may be writing. When the answer comes from a newer release, or
 * does not come at all, Next loads the whole page instead, and the words are gone. A release goes live
 * while tabs are open, so this happened each time (#card1363).
 * >>> RULE: a refresh that was held back is owed, and made as soon as the person goes on: to another tab, or
 * out of a card. Without that the next tab showed old words, and an edit there put them back (#card1430).
 * >>> A burst of events (one card move publishes two or three) becomes ONE refresh.
 * >>> The `resync` that arrives right after the first connect is skipped: the page was rendered a
 * moment ago. A later one (the tab was hidden, the connection dropped) does refresh.
 * >>> `afterBack`: the browser's Back shows the page as it was on the first visit, whatever has changed since. Home
 * went on counting a card as waiting that had just been accepted (#card1371). Such a page is read again at once.
 */
export function LiveRefresh({ areas, projectId, afterBack = false }: { areas: readonly string[]; projectId?: string | null; afterBack?: boolean }) {
  const router = useRouter();
  const [old] = useState(() => afterBack && shown.has(areas));
  const settled = useRef(old);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const owed = useRef(false);
  const refresh = useCallback(() => { owed.current = mayBeWriting(); if (!owed.current) router.refresh(); }, [router]);
  const address = useSearchParams().toString();      // the tab and the open card are in it
  useEffect(() => { if (owed.current) refresh(); }, [address, refresh]);
  useEffect(() => {
    const t = setTimeout(() => { settled.current = true; }, 3000);
    return () => { clearTimeout(t); if (timer.current) clearTimeout(timer.current); };
  }, []);
  useLive({ areas, projectId }, (ev) => {
    if (ev.action === "resync" && !settled.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(refresh, 250);
  });
  useEffect(() => { shown.add(areas); }, [areas]);
  useEffect(() => { if (old) readAgain(); }, [old]);
  return null;
}
