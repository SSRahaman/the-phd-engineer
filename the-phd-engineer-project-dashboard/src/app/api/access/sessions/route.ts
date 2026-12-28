import { fail, json, person, wrongQuery } from "@/lib/api";
import { publish } from "@/lib/live";
import { currentSessionId } from "@/lib/auth/authenticate";
import { audit } from "@/lib/auth/audit";
import { describeAgent } from "@/lib/auth/http";
import { hasScope, type Principal } from "@/lib/auth/principal";
import { SESSION_LIST_MAX, endAllSessions, listSessions } from "@/lib/auth/sessions";
import { getUser } from "@/lib/auth/users";

/**
 * The browsers a person is signed in on, most recently used first.
 *
 * GET              your own; `?user=<id>` someone else's (admin)
 * DELETE           sign out every one of YOUR browsers EXCEPT the one asking
 * DELETE ?user=<id> sign out every browser of that person (admin) — all of them, this one too if
 *                  it is theirs; to keep your own, leave `user` out
 * Every one, including any past the end of the list. `more: true` → there are more live sessions
 * than the list shows (the page says so).
 *
 * >>> RULE: a person sees and ends only their own; another person's need the admin permission,
 * checked here (403), whatever the page shows. An unknown id is a 404 for an admin only, so a
 * member learns nothing about who exists.
 */
type Target = { userId: string; self: boolean; email: string | null } | Response;

async function target(req: Request, p: Principal): Promise<Target> {
  const asked = new URL(req.url).searchParams.get("user");
  if (!asked || asked === p.userId) return { userId: p.userId ?? "", self: true, email: p.email };
  if (!hasScope(p, "admin")) return fail('forbidden — another person\'s sessions need the "admin" permission', 403);
  const u = await getUser(asked);
  if (!u) return fail("no such person", 404);
  return { userId: u.id, self: false, email: u.email };
}

export async function GET(req: Request) {
  const p = await person(req, "read");
  if (p instanceof Response) return p;
  if (!p.userId) return json({ sessions: [], more: false });
  const t = await target(req, p);
  if (t instanceof Response) return t;
  const here = currentSessionId(req);
  const rows = await listSessions(t.userId, SESSION_LIST_MAX + 1);
  const sessions = rows.slice(0, SESSION_LIST_MAX).map((s) => ({
    sid: s.sid, label: describeAgent(s.userAgent), ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, current: s.id === here,
  }));
  return json({ sessions, more: rows.length > SESSION_LIST_MAX });
}

export async function DELETE(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const strange = wrongQuery(req, "user"); if (strange) return strange;
  if (!p.userId) return json({ ok: true, ended: 0 });
  const t = await target(req, p);
  if (t instanceof Response) return t;
  if (t.self) {
    const ended = await endAllSessions(p.userId, currentSessionId(req));
    audit("session.end_others", { actor: p.name, userId: p.userId, detail: `${ended} session(s)` });
    publish({ area: "access", action: "delete", projectId: null, entityId: null, by: p.name });
    return json({ ok: true, ended });
  }
  const ended = await endAllSessions(t.userId);
  audit("session.end_all", { actor: p.name, userId: p.userId, detail: `${t.email}: ${ended} session(s)` });
  publish({ area: "access", action: "delete", projectId: null, entityId: t.userId, by: p.name });
  return json({ ok: true, ended });
}
