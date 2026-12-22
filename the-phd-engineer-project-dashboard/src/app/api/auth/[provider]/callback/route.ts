import { authRequired, publicOrigin } from "@/lib/runtime";
import { viewerCookie } from "@/lib/auth/viewer";
import { safeEqual } from "@/lib/auth/crypto";
import { clearCookieHeader, knownBrowserCookie, openEnvelope, readCookie, redirectWithCookies, safeNext } from "@/lib/auth/http";
import { firebaseGoogleFinish, firebaseReady } from "@/lib/auth/firebase";
import { callbackUrl, googleViaFirebase, identify, isProvider } from "@/lib/auth/providers";
import { startSession } from "@/lib/auth/sessions";
import { signInWithFirebaseGoogle, signInWithProvider } from "@/lib/auth/signIn";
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

/** `f`: Firebase's session id, when Google went through Firebase (see the start route). */
interface Sealed { p: string; s: string; v: string; n: string; c: boolean; f?: string }

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const origin = publicOrigin(req);
  const clear = clearCookieHeader(req, OAUTH_COOKIE, "/api/auth");
  const sealed = openEnvelope<Sealed>("oauth-state", readCookie(req, OAUTH_COOKIE));
  const back = (error: string) => redirectWithCookies(`${origin}/${sealed?.c ? "setup" : "login"}?error=${error}`, [clear]);

  if (!authRequired() || !isProvider(provider)) return back("provider_off");
  const url = new URL(req.url);
  const q = url.searchParams;
  if (q.get("error")) return back("provider_denied");
  const code = q.get("code");
  const state = q.get("state");
  const viaFirebase = provider === "google" && googleViaFirebase();
  // >>> Two ways to prove that this answer is for THIS browser, one per way in:
  //   the app's own client: our `state`, which Google hands back, equals the one sealed in the cookie;
  //   through Firebase: the address carries FIREBASE's state, not ours, so the proof is the session id
  //   sealed in the cookie, which Firebase checks against the one this sign-in was started with.
  // Either way, a browser without the cookie this server sealed for it gets nowhere.
  if (!sealed || sealed.p !== provider || !code) return back("provider_state");
  if (viaFirebase ? !sealed.f : !state || !safeEqual(state, sealed.s)) return back("provider_state");
  if (await methodSwitchedOff(provider)) return back("method_off");

  // A signed return path selects a separate reader session. Never enrol a guest
  // as a member, claim the workspace or create a dashboard session on this path.
  // >>> RULE: the path alone decides, whatever follows it. The reader's address holds the open page and may
  // hold more later, and an address this line did not know would sign the guest in as a member.
  const shared = !sealed.c && /^\/shared(?:[?#]|$)/.test(sealed.n);
  if (shared && provider !== "google") return back("provider_off");
  const enterViewer = (email: string | null) => {
    if (!email) return back("provider_denied");
    return redirectWithCookies(origin + sealed.n, [viewerCookie(req, email), clear]);
  };
  let r: Awaited<ReturnType<typeof signInWithProvider>>;
  if (viaFirebase) {
    const fb = firebaseReady();
    if (!fb?.google) return back("provider_off");
    // The address Google sent the browser to, as the browser saw it (Cloud Run hands the app another).
    const p = await firebaseGoogleFinish(fb, `${callbackUrl(origin, provider)}${url.search}`, sealed.f!);
    if ("error" in p) return back(p.error === "firebase_off" ? "firebase_off" : p.error === "disabled" ? "disabled" : "provider_exchange");
    if (shared) return enterViewer(p.who.signInProvider === "google.com" && p.who.emailVerified ? p.who.email : null);
    r = await signInWithFirebaseGoogle(req, p.who, { claim: sealed.c === true });
  } else {
    const who = await identify(provider, { origin, code, verifier: sealed.v });
    if ("error" in who) return back(who.error);
    if (shared) return enterViewer(who.provider === "google" ? who.email : null);
    r = await signInWithProvider(req, who, { claim: sealed.c === true });
  }
  if (!r.ok) return back(r.error);
  const s = await startSession(r.user.id, req);
  return redirectWithCookies(`${origin}${withEndedNotice(safeNext(sealed.n), s.ended)}`, [s.setCookie, clear, knownBrowserCookie(req, r.user.email)]);
}
