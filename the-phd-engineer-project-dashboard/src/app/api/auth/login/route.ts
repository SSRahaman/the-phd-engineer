import { BodyError, fail, readJson } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { attempts, countAttempt, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies } from "@/lib/auth/http";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, signInWithPassword } from "@/lib/auth/signIn";
import { normalizeEmail, publicUser } from "@/lib/auth/users";

/**
 * Email + password.
 *
 * >>> Throttled two ways, both shared by every instance (see lib/auth/audit.ts):
 *   - 8 failures per 15 min for one email FROM one address — stops guessing one account, without
 *     letting a stranger lock the owner out by failing on purpose from somewhere else;
 *   - 40 failures per 15 min from one address across all emails — stops trying one common
 *     password against many accounts.
 */
const WINDOW = 15 * 60;

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  try {
    const body = await readJson<{ email?: unknown; password?: unknown }>(req);
    const ip = clientIp(req) ?? "?";
    const perAccount = `login:${normalizeEmail(body.email) ?? "?"}|${ip}`;
    const perAddress = `login-ip:${ip}`;
    if ((await attempts(perAccount, WINDOW)) >= 8 || (await attempts(perAddress, WINDOW)) >= 40) return tooMany(WINDOW, "Too many failed sign-ins");
    const r = await signInWithPassword(req, body);
    if (!r.ok) {
      if (r.error === "bad_credentials") await Promise.all([countAttempt(perAccount, WINDOW), countAttempt(perAddress, WINDOW)]);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "disabled" ? 403 : 401);
    }
    const s = await startSession(r.user.id, req);
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie]);
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
