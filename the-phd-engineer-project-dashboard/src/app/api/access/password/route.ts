import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { currentSessionId } from "@/lib/auth/authenticate";
import { audit, reserveAttempts, tooMany } from "@/lib/auth/audit";
import { hashPassword, verifyPassword } from "@/lib/auth/crypto";
import { endAllSessions } from "@/lib/auth/sessions";
import { passwordProblem } from "@/lib/auth/signIn";
import { getUser, patchUser } from "@/lib/auth/users";

/**
 * Set or change your own password.
 * >>> If you already have one, the CURRENT password is required — a browser left open must not be
 * enough to lock its owner out. >>> Changing it signs every OTHER browser out.
 * >>> Guessing the current password is throttled per person; the attempt is reserved BEFORE the
 * password is checked, so a parallel burst gets no more tries than the limit.
 */
const WINDOW = 15 * 60;

export async function PUT(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  if (!p.userId) return fail("sign-in is not turned on for this dashboard", 409);
  const user = await getUser(p.userId);
  if (!user) return fail("unauthorized", 401);
  const hold = await reserveAttempts(WINDOW, [[`pw:${user.id}`, 8]]);
  if (!hold.granted) return tooMany(WINDOW);
  try {
    const body = await readJson<{ current?: unknown; next?: unknown }>(req);
    const problem = passwordProblem(body.next);
    if (problem) { await hold.release(); return fail(problem); }
    if (user.passwordHash && !(await verifyPassword(typeof body.current === "string" ? body.current : "", user.passwordHash))) {
      return fail("the current password is not right", 403);
    }
    await hold.release();
    await patchUser(user.id, { passwordHash: await hashPassword(body.next as string) });
    const ended = await endAllSessions(user.id, currentSessionId(req));
    audit("password.change", { actor: user.name, userId: user.id, detail: `${ended} other session(s) signed out` });
    return json({ ok: true, endedSessions: ended });
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
