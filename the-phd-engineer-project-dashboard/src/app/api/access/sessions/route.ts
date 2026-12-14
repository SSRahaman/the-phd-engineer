import { json, person } from "@/lib/api";
import { currentSessionId } from "@/lib/auth/authenticate";
import { audit } from "@/lib/auth/audit";
import { describeAgent } from "@/lib/auth/http";
import { SESSION_LIST_MAX, endAllSessions, listSessions } from "@/lib/auth/sessions";

/**
 * The browsers you are signed in on, most recently used first. DELETE signs out every one EXCEPT
 * the one asking — all of them, including any past the end of the list.
 * `more: true` → there are more live sessions than the list shows (the page says so).
 */
export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  if (!p.userId) return json({ sessions: [], more: false });
  const here = currentSessionId(req);
  const rows = await listSessions(p.userId, SESSION_LIST_MAX + 1);
  const sessions = rows.slice(0, SESSION_LIST_MAX).map((s) => ({
    sid: s.sid, label: describeAgent(s.userAgent), ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, current: s.id === here,
  }));
  return json({ sessions, more: rows.length > SESSION_LIST_MAX });
}

export async function DELETE(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  if (!p.userId) return json({ ok: true, ended: 0 });
  const ended = await endAllSessions(p.userId, currentSessionId(req));
  audit("session.end_others", { actor: p.name, userId: p.userId, detail: `${ended} session(s)` });
  return json({ ok: true, ended });
}
