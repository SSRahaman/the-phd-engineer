import { BodyError, fail, readJson } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { attempts, countAttempt, tooMany } from "@/lib/auth/audit";
import { clientIp, fromOurPages, jsonWithCookies } from "@/lib/auth/http";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, claimWithPassword } from "@/lib/auth/signIn";
import { publicUser } from "@/lib/auth/users";

/**
 * Claim a fresh workspace: create its owner and sign them in. Works exactly once — the moment a
 * user exists this route refuses, whatever the setup code.
 */
const WINDOW = 15 * 60;

export async function POST(req: Request) {
  if (!authRequired()) return fail("sign-in is not turned on for this dashboard", 409);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  // The setup code is the only thing between a stranger and a fresh workspace: bound the guessing.
  const key = `setup:${clientIp(req) ?? "?"}`;
  if ((await attempts(key, WINDOW)) >= 10) return tooMany(WINDOW);
  try {
    const body = await readJson<{ setupCode?: unknown; name?: unknown; email?: unknown; password?: unknown }>(req);
    const r = await claimWithPassword(req, body);
    if (!r.ok) {
      if (r.error === "setup_code") await countAttempt(key, WINDOW);
      return fail(SIGN_IN_MESSAGE[r.error], r.error === "already_claimed" ? 409 : 400);
    }
    const s = await startSession(r.user.id, req);
    return jsonWithCookies({ ok: true, user: publicUser(r.user) }, [s.setCookie]);
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
