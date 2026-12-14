"use client";
import { useSyncExternalStore } from "react";
import { fmtDateTime, fmtRelative } from "@/lib/fmt";

/*
  One clock for every relative time on the page: it ticks twice a minute and only while something
  is showing a time. (A tick re-renders text; it asks the server nothing.)
*/
let now = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const subscribers = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  now = Date.now();
  subscribers.add(fn);
  timer ??= setInterval(() => { now = Date.now(); for (const s of subscribers) s(); }, 30_000);
  return () => {
    subscribers.delete(fn);
    if (subscribers.size === 0 && timer) { clearInterval(timer); timer = null; }
  };
}

/**
 * "4 min ago", with the absolute time on hover. The ONE way a time is shown.
 *
 * >>> The server renders the words from ITS clock and the browser re-reads from its own a moment
 * later, so the two can differ by one step ("59 sec" / "1 min"); that is expected, hence
 * `suppressHydrationWarning`. The hover title is added only in the browser: it is formatted in
 * the reader's time zone, which the server does not know.
 */
export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const tick = useSyncExternalStore<number | null>(subscribe, () => now, () => null);
  return (
    <time dateTime={iso} title={tick === null ? undefined : fmtDateTime(iso)} className={className} suppressHydrationWarning>
      {fmtRelative(iso, tick || undefined)}
    </time>
  );
}
