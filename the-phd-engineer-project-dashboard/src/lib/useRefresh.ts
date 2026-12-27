"use client";
import { useCallback, useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { anybodyThere, noAnswer } from "./liveConnection";
import { askForPage, isKept, partLeft } from "./pageRefresh";

/**
 * Reads this page from the server once more, after a change it has to show. Why this and not
 * `router.refresh()`: lib/pageRefresh.ts. A page that is opened is read anyway, so nothing asks after `router.push`.
 */
export function useRefresh(): () => void {
  const router = useRouter();
  return useCallback(() => askForPage(router), [router]);
}

/**
 * "Try again" for what a page of the server could not read: `busy` and `onRetry` go into `LoadFailed`. `reset` is run with the new page.
 * >>> RULE: it asks first whether anybody is there. When nobody answers, Next loads the whole page in its place, and
 * the browser shows its error page. So the server is looked for, and the page is read when it is back.
 */
export function useAskAgain(reset?: () => void): { busy: boolean; onRetry: () => void } {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  const again = async () => { if (await anybodyThere()) start(() => { refresh(); reset?.(); }); else noAnswer(); };
  return { busy, onRetry: () => start(again) };
}

/**
 * Calls `onShown` once for each answer of the server that comes on the screen. `kept` is true when the browser
 * brought it back (Back, Forward): then it may be old. `part` is any object the server gave to this component.
 * >>> RULE: a page that copies the answer into its own state reads again when `kept`. Its state is new, and begins with the old words.
 */
export function usePageShown(part: object, onShown: (kept: boolean) => void): void {
  const seen = useRef<object | null>(null);
  useEffect(() => {
    if (seen.current !== part) onShown(isKept(part));
    seen.current = part;
    return () => partLeft(part);
  }, [part, onShown]);
}
