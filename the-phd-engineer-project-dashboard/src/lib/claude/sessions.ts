import "server-only";
import { getDocStore } from "../store";
import { CLAUDE_SESSIONS } from "../store/collections";
import { isSafeDocKey } from "../store/docs";

/**
 * Claude Code sessions, as synced from the user's devices.
 *
 * >>> WHAT a session is here: Claude Code writes every conversation to a JSONL transcript on the
 * machine it runs on. The device agent uploads that file incrementally (`POST /api/claude/sync`),
 * so a conversation started on the laptop can be read — and its context picked up — from the
 * desktop or a phone. One document per session, keyed by Claude's own session id; the turns and
 * the raw bytes live beside it (see lib/claude/sync.ts).
 */
export interface ClaudeSession {
  /** Claude Code's own session uuid. */
  id: string;
  projectId: string | null;
  /**
   * The person whose devices may continue this session (the owner of the device that first sent
   * it). Absent on a session synced before this was recorded. See `sessionOwner` in sync.ts.
   */
  userId?: string | null;
  /** The device that wrote last. */
  deviceId: string | null;
  deviceName: string | null;
  /** Every device this session has been continued on. */
  devices: string[];
  cwd: string | null;
  gitBranch: string | null;
  /** The first thing the person asked — what the list shows when the session has no name. */
  title: string | null;
  model: string | null;
  startedAt: string;
  lastActivityAt: string;
  status: "active" | "idle" | "ended";
  turnCount: number;
  lineCount: number;
  byteCount: number;
  parts: number;
}

export interface SessionFilter { projectId?: string | null; deviceId?: string | null; limit?: number }

/** Most recently active first. */
export async function listSessions(filter: SessionFilter = {}): Promise<ClaudeSession[]> {
  const docs = await getDocStore();
  const where: Array<[string, "==", string]> = [];
  if (filter.projectId) where.push(["projectId", "==", filter.projectId]);
  if (filter.deviceId) where.push(["deviceId", "==", filter.deviceId]);
  const rows = await docs.query<Omit<ClaudeSession, "id">>(CLAUDE_SESSIONS, {
    where, orderBy: ["lastActivityAt", "desc"], limit: Math.min(Math.max(Math.floor(filter.limit ?? 50), 1), 500),
  });
  // >>> A time in the future can only be on a row stored before sync clamped times to its clock (lib/claude/sync.ts).
  // It goes LAST, not first: it cannot be told apart from one planted to stay on top — and the
  // first session listed is what `phd pull` takes when it is given no id. (`sort` is stable.)
  const later = Date.now() + 5 * 60_000;
  const ahead = (r: { lastActivityAt: string }) => Number(Date.parse(r.lastActivityAt) > later);
  return rows.sort((a, b) => ahead(a) - ahead(b)).map((r) => withStatus(r as ClaudeSession));
}

export async function getSession(id: string): Promise<ClaudeSession | null> {
  if (!isSafeDocKey(id)) return null;
  const row = await (await getDocStore()).get<Omit<ClaudeSession, "id">>(CLAUDE_SESSIONS, id);
  return row ? withStatus(row as ClaudeSession) : null;
}

/** Sessions active in the last `hours` — what Home shows. */
export async function recentSessions(hours = 24, limit = 12): Promise<ClaudeSession[]> {
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  return (await listSessions({ limit: 60 })).filter((s) => s.lastActivityAt >= since).slice(0, limit);
}

const ACTIVE_MS = 3 * 60_000;
/*
  >>> "active" is DERIVED from the last upload, not stored: a session whose machine went to sleep
  never sends a goodbye, so a stored "active" would stay true forever. Only "ended" is a fact the
  device reports (the SessionEnd hook).
*/
function withStatus(row: ClaudeSession): ClaudeSession {
  // The images a session shows, its skills, and when each device first sent it are bookkeeping
  // (sync.ts), not part of the session a reader is sent.
  const s = { ...row } as ClaudeSession & { attachmentIds?: unknown; attachmentIdsAt?: unknown; deviceSince?: unknown; skillNames?: unknown; skillsWaiting?: unknown };
  delete s.attachmentIds;
  delete s.attachmentIdsAt;
  delete s.deviceSince;
  delete s.skillNames;
  delete s.skillsWaiting;
  if (s.status === "ended") return s;
  const age = Date.now() - Date.parse(s.lastActivityAt);
  const fresh = age >= -60_000 && age < ACTIVE_MS;
  return { ...s, status: fresh ? "active" : "idle" };
}
