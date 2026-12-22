"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";

/*
  The browser end of the live feed (server: lib/live.ts, GET /api/live).

  >>> ONE EventSource per tab, however many components listen. Every `useLive` call registers a
  callback on a shared connection; the connection opens with the first listener and closes with
  the last. Opening one per component would multiply server connections by the number of widgets
  on screen.

  >>> The tab disconnects while it is hidden and reconnects when it is shown again. A phone left
  in a pocket must not hold a Cloud Run connection open all day. On every (re)connect listeners
  get a synthetic `{ action: "resync" }` event — whatever happened while the tab was away was
  missed, so the honest thing is to re-read.

  >>> An event says WHAT changed, never the new data: re-fetch through the normal API in the callback.
*/

export interface LiveEvent {
  id: string;
  ts: string;
  area: string;
  projectId: string | null;
  entityId: string | null;
  action: string;
  by: string | null;
  text?: string | null;
}
export type LiveStatus = "off" | "connecting" | "live";
export interface LiveFilter { areas?: readonly string[]; projectId?: string | null }

type Listener = (ev: LiveEvent) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();
let source: EventSource | null = null;
let status: LiveStatus = "off";
let revision: string | null = null;
let wired = false;

function setStatus(next: LiveStatus) {
  if (status === next) return;
  status = next;
  for (const fn of statusListeners) fn();
}

function open() {
  if (source || typeof window === "undefined" || document.hidden || listeners.size === 0) return;
  setStatus("connecting");
  const es = new EventSource("/api/live");
  source = es;
  es.onopen = () => {
    setStatus("live");
    const resync: LiveEvent = { id: `resync-${Date.now()}`, ts: new Date().toISOString(), area: "*", projectId: null, entityId: null, action: "resync", by: null };
    for (const fn of [...listeners]) fn(resync);
  };
  es.onerror = () => setStatus(es.readyState === EventSource.CLOSED ? "off" : "connecting");   // the browser retries by itself
  es.addEventListener("release", (event) => {
    const id = (event as MessageEvent<string>).data;
    if (es !== source || !/^[a-f0-9]{20}$/.test(id)) return;
    revision = id;
    for (const fn of statusListeners) fn();
  });
  es.addEventListener("change", (m) => {
    let ev: LiveEvent;
    try { ev = JSON.parse((m as MessageEvent<string>).data) as LiveEvent; } catch { return; }
    for (const fn of [...listeners]) fn(ev);
  });
}

function close() {
  source?.close();
  source = null;
  setStatus("off");
}

function wire() {
  if (wired || typeof document === "undefined") return;
  wired = true;
  document.addEventListener("visibilitychange", () => (document.hidden ? close() : open()));
}

/**
 * Call `onEvent` for every change that matches the filter. A `resync` event (sent on connect and
 * reconnect) always matches — treat it as "reload what you show".
 */
export function useLive(filter: LiveFilter, onEvent: (ev: LiveEvent) => void): void {
  const cb = useRef(onEvent);
  useEffect(() => { cb.current = onEvent; });
  const areas = filter.areas?.join(",") ?? "";
  const projectId = filter.projectId ?? null;
  useEffect(() => {
    const wanted = areas ? new Set(areas.split(",")) : null;
    const fn: Listener = (ev) => {
      if (ev.action !== "resync") {
        if (wanted && !wanted.has(ev.area)) return;
        if (projectId && ev.projectId && ev.projectId !== projectId) return;
      }
      cb.current(ev);
    };
    listeners.add(fn);
    wire();
    open();
    return () => {
      listeners.delete(fn);
      if (listeners.size === 0) close();
    };
  }, [areas, projectId]);
}

/** Latest release reported by the shared stream. No second connection or polling. */
export function useLiveRevision(): string | null {
  return useSyncExternalStore(
    (fn) => { statusListeners.add(fn); return () => { statusListeners.delete(fn); }; },
    () => revision,
    () => null,
  );
}

/** "live" while the feed is connected — for the indicator in the shell. */
export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(
    (fn) => { statusListeners.add(fn); return () => { statusListeners.delete(fn); }; },
    () => status,
    () => "off" as LiveStatus,
  );
}
