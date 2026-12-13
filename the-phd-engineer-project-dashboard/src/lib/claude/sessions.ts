import "server-only";
import { getDocStore } from "../store";
import { CLAUDE_SESSIONS } from "../store/collections";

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
    where, orderBy: ["lastActivityAt", "desc"], limit: Math.min(Math.max(filter.limit ?? 50, 1), 500),
  });
  return rows.map((r) => withStatus(r as ClaudeSession));
}

export async function getSession(id: string): Promise<ClaudeSession | null> {
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(id)) return null;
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
function withStatus(s: ClaudeSession): ClaudeSession {
  if (s.status === "ended") return s;
  const fresh = Date.now() - Date.parse(s.lastActivityAt) < ACTIVE_MS;
  return { ...s, status: fresh ? "active" : "idle" };
}
