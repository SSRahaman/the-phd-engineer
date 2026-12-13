import "server-only";
import { getDocStore } from "../store";
import { AUDIT, RATE_LIMITS } from "../store/collections";
import { publicId, sha256hex } from "./crypto";

/**
 * Two small ledgers: the audit trail (who did what to access) and the throttle counters.
 */

const AUDIT_DAYS = 180;

export interface AuditEntry {
  id: string;
  at: string;
  /** dotted verb: "login.ok" | "login.fail" | "token.create" | "token.revoke" | "user.update" | … */
  event: string;
  /** display name of whoever did it (never a credential) */
  actor: string | null;
  userId: string | null;
  detail: string | null;
  ip: string | null;
}

/**
 * Record a security-relevant event.
 * >>> RULE: never throws and never blocks the action — an audit store that is briefly down must
 * not stop someone signing in. >>> RESTRICTION: `detail` is a short description for a person
 * (a token's NAME, an email, a role); never a token, a password or a code.
 */
export function audit(event: string, e: { actor?: string | null; userId?: string | null; detail?: string | null; ip?: string | null } = {}): void {
  const now = Date.now();
  // The id starts with the time, zero-padded, so document-id order is chronological.
  const id = `${now.toString(36).padStart(10, "0")}-${publicId("", 6)}`;
  void (async () => {
    try {
      await (await getDocStore()).set(AUDIT, id, {
        at: new Date(now).toISOString(),
        event,
        actor: e.actor ?? null,
        userId: e.userId ?? null,
        detail: e.detail ? String(e.detail).slice(0, 300) : null,
        ip: e.ip ?? null,
        expireAt: new Date(now + AUDIT_DAYS * 86_400_000).toISOString(),
      });
    } catch (err) {
      console.error("[audit] could not record", event, (err as Error).message);
    }
  })();
}

export async function listAudit(limit = 100): Promise<AuditEntry[]> {
  const rows = await (await getDocStore()).query<Omit<AuditEntry, "id">>(AUDIT, { orderBy: ["at", "desc"], limit: Math.min(Math.max(limit, 1), 500) });
  return rows.map((r) => ({ id: r.id, at: r.at, event: r.event, actor: r.actor, userId: r.userId, detail: r.detail, ip: r.ip }));
}

/**
 * Fixed-window counters, shared by every instance.
 *
 * >>> WHY in the database and not in memory: Cloud Run runs several instances and adds more under
 * load. A counter held in one process would let an attacker multiply their attempts by the number
 * of instances — and get MORE attempts by causing more load.
 * >>> The window is part of the key (`floor(now / window)`), so a counter needs no reset: a new
 * window is simply a new document, and old ones expire by TTL.
 */
function bucketId(key: string, windowSec: number, now: number): string {
  return sha256hex(`${key}|${windowSec}|${Math.floor(now / (windowSec * 1000))}`).slice(0, 40);
}

/** How many times `key` was counted in the current window (without counting now). */
export async function attempts(key: string, windowSec: number): Promise<number> {
  const doc = await (await getDocStore()).get<{ count?: number }>(RATE_LIMITS, bucketId(key, windowSec, Date.now()));
  return Number(doc?.count) || 0;
}

/** Count one more for `key`; returns the new total for the current window. */
export async function countAttempt(key: string, windowSec: number): Promise<number> {
  const now = Date.now();
  const docs = await getDocStore();
  const id = bucketId(key, windowSec, now);
  const n = await docs.increment(RATE_LIMITS, id, "count", 1);
  if (n === 1) {
    // First hit of the window: stamp when the row may be swept. Twice the window, so a row is never
    // removed while it is still being counted.
    await docs.patch(RATE_LIMITS, id, { expireAt: new Date(now + windowSec * 2000).toISOString() }).catch(() => {});
  }
  return n;
}

/** Seconds until the current window for `windowSec` ends — the honest `Retry-After`. */
export function retryAfter(windowSec: number): number {
  const ms = windowSec * 1000;
  return Math.max(1, Math.ceil((ms - (Date.now() % ms)) / 1000));
}

/** A 429 with `Retry-After`, in the API's error shape. */
export function tooMany(windowSec: number, what = "Too many attempts"): Response {
  const wait = retryAfter(windowSec);
  return new Response(JSON.stringify({ error: `${what} — try again in ${Math.ceil(wait / 60)} min`, code: "throttled" }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": String(wait) },
  });
}
