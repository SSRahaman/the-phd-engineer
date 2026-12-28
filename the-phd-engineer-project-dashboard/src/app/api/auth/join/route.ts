import { BodyError, fail, json, notText, readJson, tooLong } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies, knownBrowserCookie, throttleAddress } from "@/lib/auth/http";
import { findInviteByCode } from "@/lib/auth/invites";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, firebaseRefusalStatus, joinWithInvite } from "@/lib/auth/signIn";
import { publicUser } from "@/lib/auth/users";
import { publish } from "@/lib/live";

/**
 * Accept an invitation by its link: GET says who the link is for, POST sets a password and signs in.
 * The code in the link is 192 random bits; guessing is throttled all the same (reserved before the
 * lookup, so a parallel burst gets no more tries than the limit).
 */
const WINDOW = 15 * 60;
const LIMIT = 20;

export async function GET(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  const hold = await reserveAttempts(WINDOW, [[`join:${throttleAddress(clientIp(req))}`, LIMIT]]);
  if (!hold.granted) return tooMany(WINDOW);
  const invite = await findInviteByCode(new URL(req.url).searchParams.get("code") || "");
  if (!invite) return fail(SIGN_IN_MESSAGE.invite_invalid, 404);
  await hold.release();
  return json({ email: invite.email, role: invite.role, expiresAt: invite.expiresAt });
}

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  const hold = await reserveAttempts(WINDOW, [[`join:${throttleAddress(clientIp(req))}`, LIMIT]]);
  if (!hold.granted) return tooMany(WINDOW);
  try {
    const body = await readJson<{ code?: unknown; name?: string; password?: unknown }>(req, { code: 1, name: 1, password: 1 });
    const wrong = notText(body, "name") ?? tooLong("The name", body.name?.trim(), 80);
    if (wrong) { await hold.release(); return wrong; }
    const r = await joinWithInvite(req, body);
    if (!r.ok) {
      if (r.error !== "invite_invalid") await hold.release();
      const firebase = firebaseRefusalStatus(r.error);
      if (firebase) return json({ error: SIGN_IN_MESSAGE[r.error], code: r.error }, firebase);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "exists" ? 409 : r.error === "method_off" ? 403 : 400);
    }
    await hold.release();
    const s = await startSession(r.user.id, req);
    // An owner with Access → People open sees the new member appear without reloading.
    publish({ area: "access", action: "create", projectId: null, entityId: null, by: r.user.name });
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie, knownBrowserCookie(req, r.user.email)]);
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
