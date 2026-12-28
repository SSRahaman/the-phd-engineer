import { BodyError, fail, json, readJson } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { audit, firstInWindow, reserveAttempts, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies, knownBrowser, knownBrowserCookie, throttleAddress } from "@/lib/auth/http";
import { signedInFrom, startSession } from "@/lib/auth/sessions";
import { activeMethods, getSignInSettings } from "@/lib/auth/signInSettings";
import { SIGN_IN_MESSAGE, firebaseRefusalStatus, signInWithPassword } from "@/lib/auth/signIn";
import { findUserByEmail, normalizeEmail, publicUser, userIdFor } from "@/lib/auth/users";

/**
 * Email + password.
 *
 * >>> Throttled three ways, all shared by every instance (see lib/auth/audit.ts), each counting
 * FAILED guesses in a 15-minute window:
 *   - 40 from one address across all emails — stops trying one common password against many accounts;
 *   - 8 for one email FROM one address — stops guessing one account from one place;
 *   - 30 for one email from ANYWHERE — so rotating addresses (a botnet, an IPv6 /64) cannot reset
 *     the budget: at most ~2,900 guesses a day at any one account, whatever the attacker owns.
 * >>> The trade-off of that last ceiling: a stranger who knows the email can use it up on purpose
 * and make password sign-in wait for the window to end. So it does not apply to a browser that
 * has signed in to the account before (lib/auth/http.ts `knownBrowser`) — that browser has a
 * bucket of its own, 8 per window. Nor does it apply on a network where the person signed in and
 * is still signed in (lib/auth/sessions.ts `signedInFrom`: their home or office, also for browsers
 * that signed in before the marker existed) — there the 8 per email+address is the bucket. During
 * such an attack the owner's usual browsers and networks, their open sessions and Google/GitHub
 * sign-in keep working; only a browser without the marker, on a network without a session, waits.
 * Each such bucket is small and the attacker cannot make one, so guesses stay bounded:
 * 30 + 8 per marker browser or signed-in network, per window.
 * >>> RULE: that pause is SOFT and VISIBLE. The refusal says what still works (a browser used
 * before, a network where the person signed in and is still signed in, Google/GitHub when set up)
 * and how long to wait, and the first refusal of each window writes "sign-in paused for <email>"
 * to the audit trail, so the owner sees it in Access → Activity.
 * The message is the same whether or not the email has an account — the ceiling counts any email.
 * The ceiling itself stays: without it, guesses from many addresses would have no bound at all.
 * >>> Per-address keys count an IPv6 caller by its /64 (`throttleAddress`).
 * >>> The attempt is RESERVED before the password is checked (`reserveAttempts`), so a parallel
 * burst cannot slip more guesses past the limits than they allow; a sign-in that succeeds gives it back.
 * >>> Password sign-in switched off by the owner (Access → Sign-in) is refused first, with 403
 * `method_off`, before any attempt is counted or any account looked up: no password is checked, so
 * there is nothing to guess, and the answer is the same for every email.
 * >>> When the workspace limits how many browsers one person may be signed in on, this sign-in may
 * end their least recently used ones; the answer says how many (`ended`) and the page tells them.
 */
const WINDOW = 15 * 60;
const ACCOUNT_LIMIT = 30;

/** The refusal when the account-wide ceiling is what stopped this attempt: what still works, then how long to wait. */
function pausedMessage(minutes: number, on: { google: boolean; github: boolean }): string {
  const providers = [on.google && "Google", on.github && "GitHub"].filter(Boolean).join(" or ");
  return "Password sign-in to this account is paused because of too many wrong passwords from other places. "
    + "You can still sign in from a browser you have used for this account before, "
    + `from a network where you signed in on another device that is still signed in${providers ? `, or with ${providers}` : ""}`
    // " — " is where the sign-in page cuts the server's words and adds its own "Try again in N min, at HH:MM."
    + ` — or wait and try again in ${minutes} min`;
}

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  // Read for every request, whatever the email, so it adds the same work to each (see the RULE below).
  const { on } = activeMethods(await getSignInSettings());
  if (!on.password) return json({ error: SIGN_IN_MESSAGE.method_off, code: "method_off" }, 403);
  let body: { email?: unknown; password?: unknown };
  try {
    body = await readJson<{ email?: unknown; password?: unknown }>(req, { email: 1, password: 1 });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
  const ip = throttleAddress(clientIp(req));
  const email = normalizeEmail(body.email) ?? "?";
  const known = email === "?" ? null : knownBrowser(req, email);
  const accountKey = `login-acct:${email}`;
  let hold = await reserveAttempts(WINDOW, [
    [`login-ip:${ip}`, 40],
    [`login:${email}|${ip}`, 8],
    known ? [`login-known:${known}`, 8] : [accountKey, ACCOUNT_LIMIT],
  ]);
  // Only once the account-wide ceiling refused (rare: an attack is on) is the person's own network
  // looked up. A refusal gave back what it took, so this asks the two per-address limits afresh.
  // >>> RULE: the SAME lookups whether or not the email has an account — the user by email, and the
  // sessions of the id that email has (`userIdFor`, which exists for every email). A refused
  // request costs nothing, so any difference in work could be timed as often as one likes, and
  // would tell who has an account. From an address where nobody signed in, both queries come back
  // empty for every email (sessions.ts `signedInFrom`).
  const paused = !hold.granted && hold.refusedBy === accountKey && email !== "?";
  const [user, familiar] = paused
    ? await Promise.all([findUserByEmail(email).catch(() => null), signedInFrom(userIdFor(email), clientIp(req)).catch(() => false)])
    : [null, false];
  if (user && familiar) {
    hold = await reserveAttempts(WINDOW, [[`login-ip:${ip}`, 40], [`login:${email}|${ip}`, 8]]);
  }
  if (!hold.granted) {
    if (hold.refusedBy !== accountKey || email === "?") return tooMany(WINDOW, "Too many failed sign-ins");
    if (await firstInWindow(accountKey, WINDOW).catch(() => false)) {
      audit("login.paused", { userId: user?.id ?? null, detail: `sign-in paused for ${email}: ${ACCOUNT_LIMIT} wrong passwords in 15 min`, ip: clientIp(req) });
    }
    return tooMany(WINDOW, (minutes) => pausedMessage(minutes, on), "sign_in_paused");
  }
  try {
    const r = await signInWithPassword(req, body);
    if (!r.ok) {
      if (r.error !== "bad_credentials") await hold.release();
      if (r.error === "method_off") return json({ error: SIGN_IN_MESSAGE.method_off, code: "method_off" }, 403);
      // Firebase keeps the passwords and could not answer (lib/auth/firebase.ts): not a wrong password.
      const firebase = firebaseRefusalStatus(r.error);
      if (firebase) return json({ error: SIGN_IN_MESSAGE[r.error], code: r.error }, firebase);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "disabled" ? 403 : 401);
    }
    await hold.release();
    const s = await startSession(r.user.id, req);
    return jsonWithCookies({ ok: true, user: publicUser(r.user), ended: s.ended }, [s.setCookie, knownBrowserCookie(req, r.user.email)]);
  } catch (e) {
    await hold.release(); // an outage is not a guess
    throw e;
  }
}
