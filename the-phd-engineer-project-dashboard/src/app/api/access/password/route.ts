import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { currentSessionId } from "@/lib/auth/authenticate";
import { audit, reserveAttempts, tooMany } from "@/lib/auth/audit";
import { hashPassword, verifyPassword } from "@/lib/auth/crypto";
import { firebasePasswordSignIn, firebaseSetPassword, type FirebaseSettings } from "@/lib/auth/firebase";
import { endAllSessions } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, firebaseRefusalStatus, passwordKeeper, passwordProblem } from "@/lib/auth/signIn";
import { getUser, patchUser, type User } from "@/lib/auth/users";

/**
 * Set or change your own password.
 * >>> If you already have one, the CURRENT password is required — a browser left open must not be
 * enough to lock its owner out. >>> Changing it signs every OTHER browser out.
 * >>> Guessing the current password is throttled per person; the attempt is reserved BEFORE the
 * password is checked, so a parallel burst gets no more tries than the limit.
 * >>> When Firebase keeps the passwords (`PHD_IDENTITY=firebase`) the change is made THERE: the
 * current password is checked by signing in to Firebase, and the new one is given to that same
 * fresh sign-in. A person whose Firebase account has no password yet (Google only) sets one with
 * "Forgot your password?" on the sign-in page, which proves the address by email: a browser left
 * open is not proof enough to give an account its first password.
 */
const WINDOW = 15 * 60;

/** Firebase keeps the passwords: change it there. Null on success, or the answer to give. */
async function changeInFirebase(s: FirebaseSettings, user: User, current: string, next: string): Promise<Response | null> {
  if (!user.firebasePassword) {
    return json({ error: "Your account has no password yet. To choose one, sign out, then on the sign-in page use “Forgot your password?”: Firebase emails you a link.", code: "no_password" }, 409);
  }
  const proved = await firebasePasswordSignIn(s, user.email, current);
  if ("error" in proved) {
    if (proved.error === "bad_credentials" || proved.error === "disabled") return fail("the current password is not right", 403);
    const code = proved.error === "firebase_throttled" || proved.error === "firebase_off" ? proved.error : "provider_unreachable";
    return json({ error: SIGN_IN_MESSAGE[code], code }, firebaseRefusalStatus(code) ?? 502);
  }
  // The password opened a Firebase account, but not this person's: not their current password.
  if (user.firebaseUid && proved.who.uid !== user.firebaseUid) return fail("the current password is not right", 403);
  const set = await firebaseSetPassword(s, proved.idToken, next);
  if ("error" in set) {
    const code = set.error === "weak_password" ? "firebase_weak" : set.error;
    return json({ error: SIGN_IN_MESSAGE[code], code }, set.error === "weak_password" ? 400 : firebaseRefusalStatus(code) ?? 502);
  }
  return null;
}

export async function PUT(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  if (!p.userId) return fail("sign-in is not turned on for this dashboard", 409);
  const user = await getUser(p.userId);
  if (!user) return fail("unauthorized", 401);
  const hold = await reserveAttempts(WINDOW, [[`pw:${user.id}`, 8]]);
  if (!hold.granted) return tooMany(WINDOW);
  try {
    const body = await readJson<{ current?: unknown; next?: unknown }>(req, { current: 1, next: 1 });
    const problem = passwordProblem(body.next);
    if (problem) { await hold.release(); return fail(problem); }
    const current = typeof body.current === "string" ? body.current : "";
    const keeper = passwordKeeper();
    if (keeper === "broken") { await hold.release(); return json({ error: SIGN_IN_MESSAGE.firebase_off, code: "firebase_off" }, 503); }
    if (keeper !== "app") {
      const refused = await changeInFirebase(keeper, user, current, body.next as string);
      // Only a wrong current password counts as a guess; any other refusal gives the attempt back.
      if (refused) { if (refused.status !== 403) await hold.release(); return refused; }
      await hold.release();
    } else {
      if (user.passwordHash && !(await verifyPassword(current, user.passwordHash))) {
        return fail("the current password is not right", 403);
      }
      await hold.release();
      await patchUser(user.id, { passwordHash: await hashPassword(body.next as string) });
    }
    const ended = await endAllSessions(user.id, currentSessionId(req));
    audit("password.change", { actor: user.name, userId: user.id, detail: `${ended} other session(s) signed out` });
    return json({ ok: true, endedSessions: ended });
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
