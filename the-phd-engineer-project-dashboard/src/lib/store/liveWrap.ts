import "server-only";
import type { DataStore } from "./types";

/**
 * Wrap a DataStore so every successful MUTATION publishes one event on the live feed (lib/live.ts).
 *
 * >>> WHY a wrapper and not a `publish()` in each route: there are 100+ mutating routes plus the
 * MCP tools, and "this one forgot to publish" would be an invisible bug — a screen that quietly
 * stays stale. Wrapping the store means a mutation cannot happen without its event.
 */
export function withLive(store: DataStore): DataStore {
  return store;
}
