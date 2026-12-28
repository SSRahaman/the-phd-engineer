import { BodyError, fail, json, notText, readJson, tooLong } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies, knownBrowserCookie, throttleAddress } from "@/lib/auth/http";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, claimWithPassword, firebaseRefusalStatus } from "@/lib/auth/signIn";
import { publicUser } from "@/lib/auth/users";

/**
 * Claim a fresh workspace: create its owner and sign them in. Works exactly once — the moment an
 * owner exists this route refuses, whatever the setup code.
 */
const WINDOW = 15 * 60;

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  // The setup code is the only thing between a stranger and a fresh workspace: bound the guessing.
  // Reserved before the code is checked, so a parallel burst gets no more tries than the limit.
  const hold = await reserveAttempts(WINDOW, [[`setup:${throttleAddress(clientIp(req))}`, 10]]);
  if (!hold.granted) return tooMany(WINDOW);
  try {
    const body = await readJson<{ setupCode?: unknown; name?: string; email?: unknown; password?: unknown }>(req, { setupCode: 1, name: 1, email: 1, password: 1 });
    const wrong = notText(body, "name") ?? tooLong("The name", body.name?.trim(), 80);
    if (wrong) { await hold.release(); return wrong; }
    const r = await claimWithPassword(req, body);
    if (!r.ok) {
      if (r.error !== "setup_code") await hold.release();
      const firebase = firebaseRefusalStatus(r.error);
      if (firebase) return json({ error: SIGN_IN_MESSAGE[r.error], code: r.error }, firebase);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "already_claimed" || r.error === "exists" ? 409 : r.error === "method_off" ? 403 : 400);
    }
    await hold.release();
    const s = await startSession(r.user.id, req);
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie, knownBrowserCookie(req, r.user.email)]);
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
