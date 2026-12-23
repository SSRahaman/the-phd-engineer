"use client";
import { useEffect, useOptimistic } from "react";

/**
 * The sign that the next page is on its way: a line along the top of the window, and the old page
 * fades (`.page-wait` in globals.css). Both wait 0.2 seconds, so a quick page shows neither.
 *
 * >>> RULE: no `loading.tsx` in this app. React keeps such a frame for 0.3 seconds once it is on the
 * screen: pages that were ready after 0.05 came after 0.31. A reload also lost the reader's place, and
 * a page that does not exist answered 200 (measured on 24 Dec 2026, #card1363).
 *
 * >>> WHY `useOptimistic`: `src/instrumentation-client.ts` calls inside Next's own transition. React
 * takes `true` back by itself when that transition is on the screen, wherever it ended: another page,
 * the same one, an error. So nothing here has to notice that a page has come.
 */
export function PageWait() {
  const [waiting, setWaiting] = useOptimistic(false);
  useEffect(() => {
    const on = () => setWaiting(true);
    window.addEventListener("phd-page-start", on);
    return () => window.removeEventListener("phd-page-start", on);
  }, [setWaiting]);
  return waiting ? <div className="page-wait" role="status" aria-label="Loading" /> : null;
}
