/*
  The browser end of the live feed (server: lib/live.ts, GET /api/live). React reads it through
  lib/useLive.ts.

  >>> TWO WAYS TO RUN, chosen by the server (`liveUpdatesOn` in lib/runtime.ts) and passed to `listen`:

  OFF (the default). A page holds no connection. It asks ONCE when the person comes back to it, the
  server says which release it runs and hangs up, and every listener gets a `resync` event: "read
  again what you show". Nothing is asked while nobody comes back, however long the tab stays open.

  ON. ONE EventSource per tab, however many components listen. It opens with the first listener and
  closes with the last. One per component would multiply server connections by the number of widgets
  on screen. The tab disconnects while it is hidden: a phone left in a pocket must not hold a Cloud
  Run connection open all day. Every (re)connect sends the same `resync`, because whatever happened
  while the tab was away was missed.

  >>> An event says WHAT changed, never the new data: re-fetch through the normal API in the callback.

  >>> WHY this is not inside the hook's file: the rule that an open page asks for nothing is what
  keeps the bill down, and it can only be tested without React (test/liveUpdates.test.ts).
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
export type LiveListener = (ev: LiveEvent) => void;

/**
 * Off: the shortest time between two reads caused by coming back.
 * >>> WHY there is one: a person who works in a terminal beside the page comes back every few
 * seconds, and one read of a large board is thousands of billed rows (#card1354).
 */
export const RETURN_GAP_MS = 30_000;

const listeners = new Set<LiveListener>();
const watchers = new Set<() => void>();
let source: EventSource | null = null;
let status: LiveStatus = "off";
let revision: string | null = null;
let standing = false;
let lastRead = 0;
let wired = false;

const changed = () => { for (const fn of watchers) fn(); };

function setStatus(next: LiveStatus) {
  if (status === next) return;
  status = next;
  changed();
}

/** Tell every listener to read again what it shows. */
function resync() {
  const ev: LiveEvent = { id: `resync-${Date.now()}`, ts: new Date().toISOString(), area: "*", projectId: null, entityId: null, action: "resync", by: null };
  for (const fn of [...listeners]) fn(ev);
}

function open() {
  if (source || typeof window === "undefined" || document.hidden || listeners.size === 0) return;
  setStatus("connecting");
  const es = new EventSource("/api/live");
  source = es;
  es.onopen = () => { setStatus("live"); resync(); };
  es.onerror = () => {
    // Off: the server has answered and hung up. Closing here is what stops the browser's own retry.
    if (!standing) { if (es === source) close(); return; }
    setStatus(es.readyState === EventSource.CLOSED ? "off" : "connecting");   // the browser retries by itself
  };
  es.addEventListener("release", (event) => {
    const id = (event as MessageEvent<string>).data;
    if (es !== source || !/^[a-f0-9]{20}$/.test(id)) return;
    revision = id;
    changed();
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

/** Off: the person is back at this page. Ask once, unless it was read a moment ago. */
function comeBack() {
  if (standing || document.hidden || Date.now() - lastRead < RETURN_GAP_MS) return;
  lastRead = Date.now();
  open();
}

/**
 * The browser's Back put a page on the screen as it was on an earlier visit. Ask now, whenever the last read was: that
 * one was for another page. Listeners hear it only when the server answers, or at once over a line that stands.
 */
export function readAgain() {
  if (status === "live") { resync(); return; }
  lastRead = Date.now();
  open();
}

function wire() {
  if (wired || typeof document === "undefined") return;
  wired = true;
  lastRead = Date.now();   // the page was read just now, to be shown at all
  document.addEventListener("visibilitychange", () => {
    if (!standing) comeBack();
    else if (document.hidden) close();
    else open();
  });
  // A window beside the terminal is never hidden, so coming back to it is only a focus.
  window.addEventListener("focus", comeBack);
}

/** Hear what the feed says. `live` is the server's setting (`useRuntime().live`). Returns the way out. */
export function listen(fn: LiveListener, live: boolean): () => void {
  standing = live;
  listeners.add(fn);
  wire();
  if (standing) open();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) close();
  };
}

/** Be told when `liveStatus()` or `liveRevision()` changes. */
export function watchLive(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
export const liveStatus = (): LiveStatus => status;
/** The latest release the server named, or null while it has not. */
export const liveRevision = (): string | null => revision;
