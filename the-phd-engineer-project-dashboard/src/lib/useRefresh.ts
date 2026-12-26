"use client";
import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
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
