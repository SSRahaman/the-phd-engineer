import { BodyError, fail, json, readJson } from "@/lib/api";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { audit, reserveAttempts, tooMany } from "@/lib/auth/audit";
import { firebaseReady, firebaseSendReset } from "@/lib/auth/firebase";
import { clientIp, fromOurPages, throttleAddress } from "@/lib/auth/http";
import { SIGN_IN_MESSAGE } from "@/lib/auth/signIn";
import { methodSwitchedOff } from "@/lib/auth/signInSettings";
import { normalizeEmail } from "@/lib/auth/users";

/**
 * "Forgot your password?" — only when Firebase keeps the passwords (`PHD_IDENTITY=firebase`).
 *
 * POST { email } → Firebase emails a link to its own page, where the person chooses a new password;
 * that page then sends them to /login. This app never sees the new password.
 *
 * >>> RULE: the answer is the same whether or not the address has an account (here or in
 * Firebase): "if an account exists, an email is on its way". A form that said "no such account"
 * would be a free list of who is a member.
 * >>> Throttled per address and per email (5 an hour each), reserved before Firebase is asked: an
 * email per request is something a stranger could otherwise send to anyone, as often as they like.
 * Firebase throttles too; ours comes first so a burst never reaches it.
 * >>> Without Firebase there is no reset by email: the app's own passwords are changed by their
 * person (Access → Password) or reset by the owner. 404, so the page offers no link.
 */
const HOUR = 60 * 60;

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  const fb = firebaseReady();
  if (!fb) return fail("Password reset by email is not available on this dashboard. Ask the workspace owner.", 404);
  if (await methodSwitchedOff("password")) return json({ error: SIGN_IN_MESSAGE.method_off, code: "method_off" }, 403);
  let body: { email?: unknown };
  try {
    body = await readJson<{ email?: unknown }>(req, { email: 1 });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
  const email = normalizeEmail(body.email);
  if (!email) return fail(SIGN_IN_MESSAGE.invalid_email);
  const hold = await reserveAttempts(HOUR, [[`reset-ip:${throttleAddress(clientIp(req))}`, 5], [`reset:${email}`, 5]]);
  if (!hold.granted) return tooMany(HOUR, "Too many reset emails asked for");
  const sent = await firebaseSendReset(fb, email, `${publicOrigin(req)}/login`);
  if ("error" in sent) {
    await hold.release(); // Firebase did not send anything: not an email spent
    if (sent.error === "firebase_throttled") return json({ error: SIGN_IN_MESSAGE.firebase_throttled, code: "firebase_throttled" }, 429);
    return json({ error: SIGN_IN_MESSAGE.firebase_off, code: "firebase_off" }, 503);
  }
  audit("password.reset_asked", { detail: email, ip: clientIp(req) });
  return json({ ok: true });
}
