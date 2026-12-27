import "server-only";
import { randomBytes } from "node:crypto";
import type { DocStore } from "./store/docs";
import { LIVE } from "./store/collections";

/**
 * The live change feed — "something changed, go re-read it".
 *
 * >>> WHY it exists: the dashboard is open on several devices at once (a laptop, a phone, a second
 * machine running Claude Code) while Claude itself writes to it through the API. Before this, a
 * card Claude moved only appeared after a reload, and the one "live" surface re-fetched a whole
 * list every three seconds. Now every mutation publishes ONE small event. With live updates on
 * (`liveUpdatesOn` in lib/runtime.ts) every open tab holds ONE EventSource (`GET /api/live`) that
 * tells it which slice to refresh.
 *
 * >>> WHY events are published and relayed while live updates are off: the server listens too. What
 * search holds in memory (lib/search/corpus.ts) and where files were last seen in use (lib/files.ts)
 * are dropped by these events, on every instance. Without them a deleted card stays findable for two minutes.
 *
 * >>> An event says WHAT changed, never the new data. The client re-reads through the normal,
 * authorised API — so the feed can never leak a field the reader's scope would not have shown,
 * and there is exactly one code path that renders data.
 *
 * >>> ACROSS INSTANCES: Cloud Run runs several copies of this server. An event published on
 * instance A must reach a browser whose EventSource is held by instance B. When the DocStore
 * supports `watch` (Firestore), `publish` also appends the event to the `live` collection and
 * every instance tails that collection, re-emitting events that originated elsewhere. A
 * single process (tests, `PHD_DB_BACKEND=memory`) needs none of that — the in-memory fan-out IS the feed.
 *
 * >>> RULE: `publish()` never throws and never blocks the mutation that called it. A lost live
 * event costs a stale tile until the next refresh; a failed write because the FEED was down
 * would cost the user's data.
 */

export type LiveArea =
  | "projects" | "boards" | "cards" | "memory" | "roadmap" | "log" | "sop" | "notes" | "docs"
  | "assets" | "drive" | "trash" | "claude" | "attachments" | "devices" | "access" | "git" | "index" | "settings" | "skills";

export interface LiveEvent {
  id: string;
  /** ISO-8601 */
  ts: string;
  area: LiveArea;
  projectId: string | null;
  entityId: string | null;
  /** short verb: "create" | "update" | "delete" | "move" | "sync" | … */
  action: string;
  /** display name of whoever did it ("you", a user's name, "Claude", a device name) — for toasts */
  by: string | null;
  /** A sentence for a person ("Claude moved #card12 — Fix login"). Only events worth a toast carry one. */
  text?: string | null;
}

type Listener = (ev: LiveEvent) => void;

interface Bus {
  /** identifies THIS process, so an instance can skip its own events when they come back from the store */
  instance: string;
  listeners: Set<Listener>;
  relay: { docs: DocStore; stop: (() => void) | null } | null;
}

/*
  >>> globalThis, not a module variable: the request proxy and the route handlers can be compiled
  into separate module graphs inside one process. A module-level Set would silently become two
  buses — publishers on one, subscribers on the other.
*/
const g = globalThis as unknown as { __phdLive?: Bus };
function bus(): Bus {
  return (g.__phdLive ??= { instance: randomBytes(6).toString("hex"), listeners: new Set(), relay: null });
}

/** How long an event document lives in the store. Long enough for every instance to read it; short enough to stay tiny. */
const RELAY_TTL_MS = 10 * 60_000;

function emit(ev: LiveEvent): void {
  for (const fn of bus().listeners) {
    try { fn(ev); } catch { /* one broken listener must not starve the others */ }
  }
}

export function publish(ev: Omit<LiveEvent, "id" | "ts">): void {
  try {
    const b = bus();
    const now = Date.now();
    const full: LiveEvent = {
      ...ev,
      // time-ordered id: sorts by creation, unique across instances
      id: `${now.toString(36).padStart(9, "0")}-${b.instance}-${randomBytes(3).toString("hex")}`,
      ts: new Date(now).toISOString(),
    };
    emit(full);
    if (b.relay) {
      void b.relay.docs
        .set(LIVE, full.id, { ...full, origin: b.instance, expiresAt: new Date(now + RELAY_TTL_MS).toISOString(), expireAt: new Date(now + RELAY_TTL_MS).toISOString() })
        .catch(() => { /* the local fan-out already happened; other instances miss one refresh hint */ });
    }
  } catch { /* never let the feed break a mutation */ }
}

/**
 * Publish an event that also SAYS something to whoever is watching ("Claude added a card: …").
 * `by` is "ai" for a token (Claude, the CLI) and "you" for a person at the dashboard.
 */
export function tell(ev: { area: LiveArea; text: string; by: string; projectId?: string | null; entityId?: string | null }): void {
  publish({ area: ev.area, projectId: ev.projectId ?? null, entityId: ev.entityId ?? null, action: "tell", by: ev.by, text: [...ev.text].slice(0, 300).join("") });
}

export function subscribe(fn: Listener): () => void {
  const b = bus();
  b.listeners.add(fn);
  return () => { b.listeners.delete(fn); };
}

/**
 * Connect the bus to the store so events cross instances. Called once by the store factory when
 * the DocStore is built; a no-op for a DocStore without `watch` (single-process backends).
 * Idempotent — calling it again with the same store does nothing, with a new store it re-attaches.
 */
export function attachLiveRelay(docs: DocStore): void {
  const b = bus();
  if (!docs.watch) { detachLiveRelay(); return; }
  if (b.relay?.docs === docs) return;
  detachLiveRelay();
  const since = new Date().toISOString();
  const stop = docs.watch(LIVE, "ts", since, (rows) => {
    for (const r of rows) {
      if (r.origin === b.instance) continue; // our own event — already delivered locally
      emit({
        id: String(r.id), ts: String(r.ts), area: r.area as LiveArea,
        projectId: (r.projectId as string | null) ?? null, entityId: (r.entityId as string | null) ?? null,
        action: String(r.action ?? "update"), by: (r.by as string | null) ?? null,
        text: (r.text as string | null) ?? null,
      });
    }
  });
  b.relay = { docs, stop };
}

export function detachLiveRelay(): void {
  const b = bus();
  try { b.relay?.stop?.(); } catch { /* already stopped */ }
  b.relay = null;
}

/** How many EventSource connections this instance is serving — for the health endpoint. */
export function liveListenerCount(): number {
  return bus().listeners.size;
}
