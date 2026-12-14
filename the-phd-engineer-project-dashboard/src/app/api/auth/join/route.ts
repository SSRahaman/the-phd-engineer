import { BodyError, fail, json, readJson } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { attempts, countAttempt, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies } from "@/lib/auth/http";
import { findInviteByCode } from "@/lib/auth/invites";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, joinWithInvite } from "@/lib/auth/signIn";
import { publicUser } from "@/lib/auth/users";
import { publish } from "@/lib/live";

/**
 * Accept an invitation by its link: GET says who the link is for, POST sets a password and signs in.
 * The code in the link is 192 random bits; guessing is throttled all the same.
 */
const WINDOW = 15 * 60;

export async function GET(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  const key = `join:${clientIp(req) ?? "?"}`;
  if ((await attempts(key, WINDOW)) >= 20) return tooMany(WINDOW);
  const invite = await findInviteByCode(new URL(req.url).searchParams.get("code") || "");
  if (!invite) { await countAttempt(key, WINDOW); return fail(SIGN_IN_MESSAGE.invite_invalid, 404); }
  return json({ email: invite.email, role: invite.role, expiresAt: invite.expiresAt });
}

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  const key = `join:${clientIp(req) ?? "?"}`;
  if ((await attempts(key, WINDOW)) >= 20) return tooMany(WINDOW);
  try {
    const body = await readJson<{ code?: unknown; name?: unknown; password?: unknown }>(req);
    const r = await joinWithInvite(req, body);
    if (!r.ok) {
      if (r.error === "invite_invalid") await countAttempt(key, WINDOW);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "exists" ? 409 : 400);
    }
    const s = await startSession(r.user.id, req);
    // An owner with Access → People open sees the new member appear without reloading.
    publish({ area: "access", action: "create", projectId: null, entityId: null, by: r.user.name });
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie]);
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
