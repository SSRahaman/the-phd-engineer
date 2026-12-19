import { authRequired, publicOrigin } from "@/lib/runtime";
import { safeEqual } from "@/lib/auth/crypto";
import { clearCookieHeader, knownBrowserCookie, openEnvelope, readCookie, redirectWithCookies, safeNext } from "@/lib/auth/http";
import { identify, isProvider } from "@/lib/auth/providers";
import { startSession } from "@/lib/auth/sessions";
import { signInWithProvider } from "@/lib/auth/signIn";
import { methodSwitchedOff } from "@/lib/auth/signInSettings";
import { withEndedNotice } from "@/lib/auth/endedNotice";

/**
 * The provider sends the person back here. Whatever happens, the one-time `phd_oauth` cookie is
 * cleared and the person lands on a page of OURS — a failure is shown on /login (or /setup when
 * this was the owner claim) as a short code the page turns into a sentence.
 * >>> A provider switched off while this sign-in was at the provider is refused here, before its
 * code is traded for an identity (`method_off`): the start route's check is not enough on its own.
 * >>> When the new session ended older ones (the workspace's limit on browsers per person), the
 * landing address carries a notice the page shows once (`withEndedNotice`).
 */
const OAUTH_COOKIE = "phd_oauth";

interface Sealed { p: string; s: string; v: string; n: string; c: boolean }

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const origin = publicOrigin(req);
  const clear = clearCookieHeader(req, OAUTH_COOKIE, "/api/auth");
  const sealed = openEnvelope<Sealed>("oauth-state", readCookie(req, OAUTH_COOKIE));
  const back = (error: string) => redirectWithCookies(`${origin}/${sealed?.c ? "setup" : "login"}?error=${error}`, [clear]);

  if (!authRequired() || !isProvider(provider)) return back("provider_off");
  const q = new URL(req.url).searchParams;
  if (q.get("error")) return back("provider_denied");
  const code = q.get("code");
  const state = q.get("state");
  if (!sealed || sealed.p !== provider || !code || !state || !safeEqual(state, sealed.s)) return back("provider_state");
  if (await methodSwitchedOff(provider)) return back("method_off");

  const who = await identify(provider, { origin, code, verifier: sealed.v });
  if ("error" in who) return back(who.error);
  const r = await signInWithProvider(req, who, { claim: sealed.c === true });
  if (!r.ok) return back(r.error);
  const s = await startSession(r.user.id, req);
  return redirectWithCookies(`${origin}${withEndedNotice(safeNext(sealed.n), s.ended)}`, [s.setCookie, clear, knownBrowserCookie(req, r.user.email)]);
}
