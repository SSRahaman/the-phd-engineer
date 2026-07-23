import "server-only";

/**
 * In-memory activity feed for LIVE change notifications. When the AI (via MCP/API)
 * or a user mutates something, a route calls `recordActivity`; the browser polls
 * `/api/activity?since=` and toasts new events + twinkles a ring. A ring buffer
 * (capped) is enough — this is ephemeral "what just happened", not an audit trail
 * (the durable per-project record is `project_log`).
 *
 * >>> WHY in-memory: the dashboard is one long-running Node process, so a shared
 * module array is the simplest correct fan-out. A multi-instance host would need a
 * pub/sub — noted for the hosting pass.
 */

export interface Activity { id: number; ts: string; actor: string; action: string; kind: string; projectId?: string }

const buf: Activity[] = [];
let seq = 0;
const CAP = 200;

export function recordActivity(a: Omit<Activity, "id" | "ts">): void {
  buf.push({ ...a, id: ++seq, ts: new Date().toISOString() });
  if (buf.length > CAP) buf.splice(0, buf.length - CAP);
}

/** Events with id > since (0 = latest only, so a fresh page doesn't replay history). */
export function activitySince(since: number): { events: Activity[]; lastId: number } {
  const events = since <= 0 ? [] : buf.filter((a) => a.id > since);
  return { events, lastId: seq };
}

/**
 * The most recent buffered events, newest-first (optionally for one project).
 * For a snapshot (e.g. the project-context bundle) — NOT the polling baseline,
 * so unlike `activitySince(0)` this deliberately DOES return history.
 */
export function recentActivity(limit = 20, projectId?: string): Activity[] {
  const rows = projectId ? buf.filter((a) => a.projectId === projectId) : buf;
  return rows.slice(-limit).reverse();
}
