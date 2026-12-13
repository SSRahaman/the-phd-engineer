import "server-only";
import type { Principal } from "./principal";

/**
 * A 30-second memory of "this credential is this principal" (or "is nobody").
 *
 * >>> WHY: the proxy authenticates EVERY request, and one page load is a dozen of them. Without
 * this each would read the session (or token) and the user from Firestore first — two reads and
 * ~30 ms of latency in front of everything.
 * >>> THE TRADE: a revoked credential keeps working on OTHER instances until their entry expires —
 * at most 30 seconds. The instance that performed the revocation evicts at once. That bound is
 * the reason the lifetime is short; do not raise it.
 * >>> On globalThis because the proxy and the route handlers may be separate module graphs in one
 * process — the handler that revokes must evict from the same map the proxy reads.
 */

export interface CachedCredential {
  /** null = looked up and found invalid (cached briefly, so a hammering bad token costs one read) */
  principal: Principal | null;
  until: number;
  /** when lastUsedAt / lastSeenAt was last written for it */
  touchedAt: number;
  /** the document id to touch (session id or token id) */
  docId: string | null;
}

const TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 10_000;
const MAX_ENTRIES = 5000;

const g = globalThis as unknown as { __phdCreds?: Map<string, CachedCredential> };
function map(): Map<string, CachedCredential> {
  return (g.__phdCreds ??= new Map());
}

export function getCredential(key: string, now = Date.now()): CachedCredential | null {
  const hit = map().get(key);
  if (!hit) return null;
  if (hit.until <= now) { map().delete(key); return null; }
  return hit;
}

export function putCredential(key: string, principal: Principal | null, docId: string | null, now = Date.now()): CachedCredential {
  const m = map();
  // A Map iterates in insertion order, so the first key is the oldest: drop it when full.
  if (m.size >= MAX_ENTRIES) {
    const oldest = m.keys().next().value;
    if (oldest !== undefined) m.delete(oldest);
  }
  const entry: CachedCredential = { principal, until: now + (principal ? TTL_MS : NEGATIVE_TTL_MS), touchedAt: 0, docId };
  m.set(key, entry);
  return entry;
}

/** Forget one credential — key is `s:<session id>` or `t:<token id>`. */
export function evictCredential(key: string): void {
  map().delete(key);
}

/** Forget everything (a user was disabled or changed role: every credential of theirs is stale). */
export function evictAllCredentials(): void {
  map().clear();
}
