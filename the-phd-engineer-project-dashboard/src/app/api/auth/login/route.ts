import { BodyError, fail, readJson } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies, knownBrowser, knownBrowserCookie } from "@/lib/auth/http";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, signInWithPassword } from "@/lib/auth/signIn";
import { normalizeEmail, publicUser } from "@/lib/auth/users";

/**
 * Email + password.
 *
 * >>> Throttled three ways, all shared by every instance (see lib/auth/audit.ts), each counting
 * FAILED guesses in a 15-minute window:
 *   - 40 from one address across all emails — stops trying one common password against many accounts;
 *   - 8 for one email FROM one address — stops guessing one account from one place;
 *   - 30 for one email from ANYWHERE — so rotating addresses (a botnet, an IPv6 /64) cannot reset
 *     the budget: at most ~2,900 guesses a day at any one account, whatever the attacker owns.
 * >>> The trade-off of that last ceiling: a stranger can use it up on purpose and make password
 * sign-in wait for the window to end. So it does not apply to a browser that has signed in to
 * the account before (lib/auth/http.ts `knownBrowser`) — that browser has a bucket of its own,
 * 8 per window. During such an attack the owner's usual browsers, their open sessions and
 * Google/GitHub sign-in keep working; only a brand-new browser has to wait.
 * >>> The attempt is RESERVED before the password is checked (`reserveAttempts`), so a parallel
 * burst cannot slip more guesses past the limits than they allow; a sign-in that succeeds gives it back.
 */
const WINDOW = 15 * 60;

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  let body: { email?: unknown; password?: unknown };
  try {
    body = await readJson<{ email?: unknown; password?: unknown }>(req);
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
  const ip = clientIp(req) ?? "?";
  const email = normalizeEmail(body.email) ?? "?";
  const known = email === "?" ? null : knownBrowser(req, email);
  const hold = await reserveAttempts(WINDOW, [
    [`login-ip:${ip}`, 40],
    [`login:${email}|${ip}`, 8],
    known ? [`login-known:${known}`, 8] : [`login-acct:${email}`, 30],
  ]);
  if (!hold.granted) return tooMany(WINDOW, "Too many failed sign-ins");
  try {
    const r = await signInWithPassword(req, body);
    if (!r.ok) {
      if (r.error !== "bad_credentials") await hold.release();
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "disabled" ? 403 : 401);
    }
    await hold.release();
    const s = await startSession(r.user.id, req);
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie, knownBrowserCookie(req, r.user.email)]);
  } catch (e) {
    await hold.release(); // an outage is not a guess
    throw e;
  }
}
