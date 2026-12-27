"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { serverAnswers } from "@/lib/liveConnection";
import { oweRefresh, pageShown, refreshOwed } from "@/lib/pageRefresh";
import { mayBeWriting, onceFree, useLive } from "@/lib/useLive";
import { usePageShown, useRefresh } from "@/lib/useRefresh";
import { useRenewUser, type ClientRuntime } from "../RuntimeProvider";

/**
 * The half of `LiveRefresh` that runs in the browser: it decides when the page is read again. Renders nothing.
 *
 * >>> The new answer is merged into what is on screen: focus, scroll position and anything being
 * typed are left alone (lib/pageRefresh.ts).
 * >>> RULE: it does not ask while someone may be writing. When the answer comes from a newer release, or
 * does not come at all, Next loads the whole page instead, and the words are gone. A release goes live
 * while tabs are open, so this happened each time (#card1363).
 * >>> RULE: a refresh that was held back is owed, and made as soon as the person goes on: to another tab, out of
 * a card, or out of the search window. Without that the next tab showed old words, and an edit there put them
 * back (#card1430). So is one whose answer was overtaken by a press on a tab.
 * >>> RULE: a page the browser had kept (Back, Forward) is owed one too. It shows what was true when it was
 * left: a project renamed since then stood in the list under its old name. The server is asked first
 * whether it is there: without a connection a kept page is still worth reading, the browser's error page is not.
 * >>> A burst of events (one card move publishes two or three) becomes ONE refresh.
 * >>> The `resync` that arrives right after the first connect is skipped: the page was rendered a
 * moment ago. A later one (the tab was hidden, the connection dropped) does refresh.
 */
export function PageRefresh({ areas, projectId, user }: { areas: readonly string[]; projectId?: string | null; user: ClientRuntime["user"] }) {
  const ask = useRefresh();
  const settled = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [held, setHeld] = useState(0);
  const refresh = useCallback(() => { if (mayBeWriting()) { oweRefresh(); setHeld((n) => n + 1); } else ask(); }, [ask]);
  const address = useSearchParams().toString();      // the tab and the open card are in it
  const renewUser = useRenewUser();
  // Not from a kept page: it may be older than what the frame knows.
  usePageShown(areas, useCallback((kept) => { pageShown(kept); if (!kept) renewUser(user); }, [renewUser, user]));
  useEffect(() => {
    if (!refreshOwed()) return;
    let left = false;
    const leave = onceFree(() => void serverAnswers().then((yes) => { if (yes && !left && refreshOwed()) refresh(); }));
    return () => { left = true; leave(); };
  }, [areas, address, held, refresh]);
  useEffect(() => {
    const t = setTimeout(() => { settled.current = true; }, 3000);
    return () => { clearTimeout(t); if (timer.current) clearTimeout(timer.current); };
  }, []);
  useLive({ areas, projectId }, (ev) => {
    if (ev.action === "resync" && !settled.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(refresh, 250);
  });
  return null;
}
