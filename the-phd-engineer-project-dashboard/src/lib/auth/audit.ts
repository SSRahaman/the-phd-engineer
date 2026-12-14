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

/** How many times `key` was counted in the current window (without counting now). Display / tests only — a limit is enforced with `reserveAttempts`. */
export async function attempts(key: string, windowSec: number): Promise<number> {
  const doc = await (await getDocStore()).get<{ count?: number }>(RATE_LIMITS, bucketId(key, windowSec, Date.now()));
  return Number(doc?.count) || 0;
}

async function bump(id: string, windowSec: number, now: number): Promise<number> {
  const docs = await getDocStore();
  const n = await docs.increment(RATE_LIMITS, id, "count", 1);
  if (n === 1) {
    // First hit of the window: stamp when the row may be swept. Twice the window, so a row is never
    // removed while it is still being counted.
    await docs.patch(RATE_LIMITS, id, { expireAt: new Date(now + windowSec * 2000).toISOString() }).catch(() => {});
  }
  return n;
}

/** Count one more for `key`; returns the new total for the current window. */
export async function countAttempt(key: string, windowSec: number): Promise<number> {
  const now = Date.now();
  return bump(bucketId(key, windowSec, now), windowSec, now);
}

export interface Reservation {
  /** false → over a limit: refuse WITHOUT doing the guarded work (nothing is held) */
  granted: boolean;
  /** Give the attempt back — it turned out not to be a guess (it succeeded, or failed for another reason). Safe to call twice. */
  release(): Promise<void>;
}

/**
 * Take one attempt from every `[key, limit]` BEFORE checking the secret they guard.
 *
 * >>> WHY reserve first: "read the counter → check the password → count the failure" lets every
 * request that arrives before the first failure is written pass the check — a parallel burst of
 * 60 guesses all ran against a limit of 8. `increment` is atomic, so the n-th request in flight
 * sees n and the (limit+1)-th is refused before any scrypt runs.
 * >>> RULE: a failed guess keeps its reservation; everything else calls `release()`. A refusal
 * gives back what it took, so hammering a limit that is already reached cannot push a DIFFERENT
 * key over (keys are taken in order — put the per-address ones first, so an address that is over
 * its own limit never touches an account-wide counter).
 * The give-back goes to the window the attempt was taken from, even if a new one began since.
 */
export async function reserveAttempts(windowSec: number, limits: ReadonlyArray<readonly [key: string, limit: number]>): Promise<Reservation> {
  const now = Date.now();
  const held: string[] = [];
  const release = async () => {
    const ids = held.splice(0);
    if (!ids.length) return;
    const docs = await getDocStore();
    await Promise.all(ids.map((id) => docs.increment(RATE_LIMITS, id, "count", -1).catch(() => 0)));
  };
  for (const [key, limit] of limits) {
    const id = bucketId(key, windowSec, now);
    const n = await bump(id, windowSec, now);
    held.push(id);
    if (n > limit) {
      await release();
      return { granted: false, release: async () => {} };
    }
  }
  return { granted: true, release };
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
