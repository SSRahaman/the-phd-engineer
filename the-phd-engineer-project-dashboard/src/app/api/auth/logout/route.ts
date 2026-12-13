import { fail } from "@/lib/api";
import { fromOurPages, jsonWithCookies, readCookie } from "@/lib/auth/http";
import { SESSION_COOKIE, endSession, endSessionCookie } from "@/lib/auth/sessions";

/** End THIS browser's session (the server-side row is deleted, not just the cookie). */
export async function POST(req: Request) {
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  const cookie = readCookie(req, SESSION_COOKIE);
  if (cookie) await endSession(cookie).catch(() => {});
  return jsonWithCookies({ ok: true }, [endSessionCookie(req)]);
}
