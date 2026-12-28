"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRuntime } from "@/components/RuntimeProvider";
import { listen, liveRevision, liveStatus, serverAway, signInEnded, watchLive, type LiveEvent, type LiveListener, type LiveStatus } from "./liveConnection";

/* The live feed for components. How a page is connected, and when it is not, is in lib/liveConnection.ts. */

export type { LiveEvent, LiveStatus };
export interface LiveFilter { areas?: readonly string[]; projectId?: string | null }

/**
 * Call `onEvent` for every change that matches the filter. A `resync` event always matches: treat
 * it as "reload what you show". With live updates off (the default) it is the only event there is,
 * sent when the person comes back to the page.
 */
export function useLive(filter: LiveFilter, onEvent: (ev: LiveEvent) => void): void {
  const { live } = useRuntime();
  const cb = useRef(onEvent);
  useEffect(() => { cb.current = onEvent; });
  const areas = filter.areas?.join(",") ?? "";
  const projectId = filter.projectId ?? null;
  useEffect(() => {
    const wanted = areas ? new Set(areas.split(",")) : null;
    const fn: LiveListener = (ev) => {
      if (ev.action !== "resync") {
        if (wanted && !wanted.has(ev.area)) return;
        if (projectId && ev.projectId && ev.projectId !== projectId) return;
      }
      cb.current(ev);
    };
    return listen(fn, live);
  }, [areas, projectId, live]);
}

/**
 * Someone may have typed words here that are not saved. Loading the page again would lose them.
 * A form that is always on the page says itself when nothing is typed in it (`data-empty`). Without that, Memory
 * and the SOP would never be read again by themselves (#card1370).
 */
export const mayBeWriting = (): boolean =>
  !!document.querySelector('dialog[open], [role="dialog"], textarea:not([data-empty] *), [contenteditable="true"], input:focus, textarea:focus');

/**
 * Calls `fn` once, as soon as nobody may be writing: now, or when the window is closed or the field is left.
 * Returns the way out. >>> WHY it watches the page: a window closes without an event, often in another part of the page.
 * `writing` is for a list that asks for its own editors only. Words in a form beside it do not hold it back then.
 */
export function onceFree(fn: () => void, writing: () => boolean = mayBeWriting): () => void {
  let over = false;
  const look = () => { if (over || writing()) return; leave(); fn(); };
  const page = new MutationObserver(look);
  const left = () => { setTimeout(look); };          // the next field has the focus a moment later
  const leave = () => { over = true; page.disconnect(); document.removeEventListener("focusout", left); };
  page.observe(document.body, { childList: true, subtree: true, attributeFilter: ["open", "data-empty"] });
  document.addEventListener("focusout", left);
  look();
  return leave;
}

/** Latest release the server named on the shared connection. No second connection or polling. */
export function useLiveRevision(): string | null {
  return useSyncExternalStore(watchLive, liveRevision, () => null);
}

/** The server cannot be reached: for the line in the shell. */
export function useServerAway(): boolean {
  return useSyncExternalStore(watchLive, serverAway, () => false);
}

/** The sign-in has ended: for the other line in the shell. */
export function useSignInEnded(): boolean {
  return useSyncExternalStore(watchLive, signInEnded, () => false);
}

/** "live" while the feed is connected: for the indicator in the shell. */
export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(watchLive, liveStatus, () => "off" as LiveStatus);
}
