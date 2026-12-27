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

  WHEN THE CONNECTION WAS GONE (#card1370), in both: the browser says that it found a network, or a request
  of the page reached nobody. The server is looked for a few times, and the page is told once it answers.
  `online` alone proves nothing, the server may still be out of reach.

  WHEN THE SIGN-IN HAS ENDED (#card1582), in both: the feed is refused, or a request of the page is. The page
  says so and stops looking. It asks again when the person comes back, who may have signed in in another tab.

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
  /** On a `resync`: the connection was gone, so everything on the screen may be old. */
  lost?: boolean;
}
export type LiveStatus = "off" | "connecting" | "live";
export type LiveListener = (ev: LiveEvent) => void;

/**
 * Off: the shortest time between two reads caused by coming back.
 * >>> WHY there is one: a person who works in a terminal beside the page comes back every few
 * seconds, and one read of a large board is thousands of billed rows (#card1354).
 */
export const RETURN_GAP_MS = 30_000;

/**
 * The server could not be reached: the seconds before each new try.
 * >>> RULE: then it stops, until the reader comes back or the browser finds a network. Never a timer that goes on.
 */
export const WAITS_S = [1, 2, 4, 8, 15];

const listeners = new Set<LiveListener>();
const watchers = new Set<() => void>();
let source: EventSource | null = null;
let status: LiveStatus = "off";
let revision: string | null = null;
let standing = false;
let lastRead = 0;
let lastAnswer = 0;
let wired = false;
let lost = false;
let away = false;
let ended = false;
let tries = 0;
let triedAt = 0;
let nextTry: ReturnType<typeof setTimeout> | undefined;

const changed = () => { for (const fn of watchers) fn(); };

function setStatus(next: LiveStatus) {
  if (status === next) return;
  status = next;
  changed();
}

/** Tell every listener to read again what it shows. */
function resync() {
  const ev: LiveEvent = { id: `resync-${Date.now()}`, ts: new Date().toISOString(), area: "*", projectId: null, entityId: null, action: "resync", by: null, lost };
  lost = false;
  for (const fn of [...listeners]) fn(ev);
}

function open() {
  if (source || typeof window === "undefined" || document.hidden || listeners.size === 0) return;
  clearTimeout(nextTry); nextTry = undefined;
  setStatus("connecting");
  const es = new EventSource("/api/live");
  source = es;
  let errors = 1;                                  // in a row. Nobody has answered yet
  es.onopen = () => { errors = 0; away = ended = false; lastAnswer = Date.now(); setStatus("live"); resync(); };
  es.onerror = () => {
    if (es !== source) return;
    const over = !standing || es.readyState === EventSource.CLOSED;
    errors += 1;
    // On: the server hangs up now and then and the browser opens the line again. Two errors in a row mean nobody is there.
    if (errors > 1 || (standing && over)) lost = true;
    if (!over) { setStatus("connecting"); if (errors > 2) void sayWhy(true); return; }
    // Off: the server has answered and hung up. Closing here is what stops the browser's own retry.
    close();
    if (lost) { tryLater(); void sayWhy(tries > 1); }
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

function tryLater() {
  if (nextTry) return;
  if (Date.now() - triedAt > 60_000) tries = 0;    // the last look ended long ago: this is another one
  if (tries >= WAITS_S.length) return;
  nextTry = setTimeout(() => {
    nextTry = undefined; tries += 1; triedAt = Date.now();
    lost = true;
    if (document.hidden) return;                   // nobody looks: comeBack() asks when somebody does
    if (standing) close();                         // on: the line seems to stand, and a request found nobody
    open();
  }, WAITS_S[tries] * 1000);
}

/** The status of the server's answer, 0 when nobody answered. */
const ask = (): Promise<number> => fetch("/api/live", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(10_000) }).then((r) => r.status, () => 0);
/** A 502 is no answer: a proxy says that it found nobody. */
export const isAnswer = (status: number): boolean => status > 0 && status < 500;

/** Is anybody there? A refusal is an answer: the sign-in has ended. */
export const anybodyThere = (): Promise<boolean> => ask().then(isAnswer);

/**
 * The feed did not open, and an EventSource does not say why. A sign-in that has ended is said at once. That nobody is
 * there is said only after some tries, because a laptop that wakes up has no network for a moment.
 */
async function sayWhy(often: boolean) {
  const status = await ask();
  if (!lost) return;                               // it was found meanwhile
  if (status === 401) refused();
  else if (often && !isAnswer(status)) { away = true; ended = false; changed(); }
}

/**
 * The server refused a request of the page, because nobody is signed in any more.
 * >>> RULE: a route that the pages use answers 401 for nothing else. What GitHub or GitLab refuse gets another status.
 */
export function refused(): void {
  clearTimeout(nextTry); nextTry = undefined;      // looking again signs nobody in
  if (standing) close();                           // on: a line from before stands on, and the next return must ask
  lost = ended = true;
  away = false;
  changed();
}

/** A request of the page reached nobody. Look for the server, so that the page reads again when it is there. */
export function noAnswer(): void {
  if (status === "connecting") lost = true;        // it is looked for already
  else tryLater();
}

/** Ask now: there is a reason not to wait for the next return. */
function askNow() { tries = 0; lastRead = Date.now(); open(); }

/** The person asks whether the server is back. On: the browser would wait for its own next try. */
export function lookAgain(): void { lost = true; close(); askNow(); }

/** The person is back at this page. Ask once, unless it was read a moment ago. On: only when the feed was refused. */
function comeBack() {
  if ((standing && !ended) || document.hidden || (!lost && Date.now() - lastRead < RETURN_GAP_MS)) return;
  askNow();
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
  window.addEventListener("online", () => {
    if (status === "connecting") close();                 // begun without a network: it may hang for minutes
    else if (Date.now() - lastAnswer < 10_000) return;    // a laptop that wakes up: the return was answered a moment ago
    lost = true;
    askNow();
  });
}

/**
 * This tab saved something after the page it was done on had been left: a card is moved, and a moment later the person
 * is on Home. The page that is open now hears of it as of any other change, or it shows the old count until they come
 * back to it (#card1655). On: the server says it itself, to every tab.
 */
export function savedHere(area: string, projectId: string | null): void {
  if (standing) return;
  const ev: LiveEvent = { id: `here-${Date.now()}`, ts: new Date().toISOString(), area, projectId, entityId: null, action: "update", by: null };
  for (const fn of [...listeners]) fn(ev);
}

/** Hear what the feed says. `live` is the server's setting (`useRuntime().live`). Returns the way out. */
export function listen(fn: LiveListener, live: boolean): () => void {
  standing = live;
  listeners.add(fn);
  wire();
  if (standing) open();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) { close(); clearTimeout(nextTry); nextTry = undefined; }
  };
}

/** Is the server there? It answers this without reading anything (HEAD in app/api/live/route.ts). */
export const serverAnswers = (): Promise<boolean> => ask().then((status) => status === 200);

/** Be told when `liveStatus()`, `liveRevision()`, `serverAway()` or `signInEnded()` changes. */
export function watchLive(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
export const liveStatus = (): LiveStatus => status;
/** The server was looked for more than once and is not there. */
export const serverAway = (): boolean => away;
/** The server is there and refuses, because the sign-in has ended. Never together with `serverAway()`. */
export const signInEnded = (): boolean => ended;
/** The latest release the server named, or null while it has not. */
export const liveRevision = (): string | null => revision;
