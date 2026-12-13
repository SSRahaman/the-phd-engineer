import { caller, json, person } from "@/lib/api";
import { currentSessionId } from "@/lib/auth/authenticate";
import { audit } from "@/lib/auth/audit";
import { describeAgent } from "@/lib/auth/http";
import { endAllSessions, listSessions } from "@/lib/auth/sessions";

/** The browsers you are signed in on. DELETE signs out every one EXCEPT the one asking. */
export async function GET(req: Request) {
  const p = await caller(req, "read");
  if (p instanceof Response) return p;
  if (!p.userId) return json({ sessions: [] });
  const here = currentSessionId(req);
  const sessions = (await listSessions(p.userId)).map((s) => ({
    sid: s.sid, label: describeAgent(s.userAgent), ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, current: s.id === here,
  }));
  return json({ sessions });
}

export async function DELETE(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  if (!p.userId) return json({ ok: true, ended: 0 });
  const ended = await endAllSessions(p.userId, currentSessionId(req));
  audit("session.end_others", { actor: p.name, userId: p.userId, detail: `${ended} session(s)` });
  return json({ ok: true, ended });
}
