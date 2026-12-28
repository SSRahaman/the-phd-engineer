import { BodyError, fail, readJson } from "@/lib/api";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { pkceChallenge, randomHex } from "@/lib/auth/crypto";
import { clientIp, cookieHeader, fromOurPages, redirectWithCookies, safeNext, sealEnvelope, throttleAddress } from "@/lib/auth/http";
import { firebaseGoogleStart, firebaseReady } from "@/lib/auth/firebase";
import { authorizeUrl, callbackUrl, googleViaFirebase, isProvider, type Provider } from "@/lib/auth/providers";
import { SIGN_IN_MESSAGE, setupCodeOk } from "@/lib/auth/signIn";
import { methodSwitchedOff } from "@/lib/auth/signInSettings";
import { isClaimed } from "@/lib/auth/users";

/**
 * Begin "Continue with Google / GitHub".
 *
 * GET  ?next=          an ordinary sign-in: 302 to the provider.
 * POST { setupCode }   the one-time owner CLAIM through a provider: the setup code is checked
 *                      HERE, before leaving for the provider, and the fact travels in the signed
 *                      cookie — so the code is never in a URL (address bar, history, logs).
 *
 * >>> The `state` and the PKCE verifier ride in a short-lived, signed, HttpOnly cookie scoped to
 * /api/auth. The callback only accepts a response whose `state` matches the cookie of the SAME
 * browser — that is what stops someone being signed in to an attacker's account by a forged link.
 * >>> A provider the owner switched off (Access → Sign-in) is refused here, before the person is
 * sent anywhere (`method_off`), and again at the callback for a sign-in that was already under way.
 */
const OAUTH_COOKIE = "phd_oauth";
const TEN_MIN = 600;

/**
 * >>> Google through Firebase (`PHD_IDENTITY=firebase`, lib/auth/firebase.ts): Firebase makes the
 * address to send the browser to, and holds the PKCE-like proof itself. What ties Google's answer
 * to THIS browser is Firebase's `sessionId`, random here and sealed in the same cookie as `state`
 * (`f`); the callback hands it back to Firebase, which refuses an answer made for another session.
 * The callback address is the same one, so one redirect address serves both ways.
 */
async function begin(req: Request, provider: Provider, next: string, claim: boolean): Promise<{ url: string; cookie: string } | { error: string }> {
  const state = randomHex(24);
  const verifier = randomHex(32);
  const origin = publicOrigin(req);
  const fb = provider === "google" && googleViaFirebase() ? firebaseReady() : null;
  let url: string | null;
  let session = "";
  if (provider === "google" && googleViaFirebase()) {
    if (!fb?.google) return { error: "provider_off" };
    session = randomHex(24);
    // Firebase forbids a `state` parameter in the address it sends Google back to: ours rides in the cookie alone.
    const made = await firebaseGoogleStart(fb, callbackUrl(origin, provider), session);
    if ("error" in made) return { error: made.error === "firebase_off" ? "firebase_off" : "provider_unreachable" };
    url = made.url;
  } else {
    url = authorizeUrl(provider, { origin, state, challenge: pkceChallenge(verifier) });
  }
  if (!url) return { error: "provider_off" };
  const sealed = sealEnvelope("oauth-state", { p: provider, s: state, v: verifier, n: next, c: claim, ...(session ? { f: session } : {}) }, TEN_MIN);
  return { url, cookie: cookieHeader(req, OAUTH_COOKIE, sealed, TEN_MIN, "/api/auth") };
}

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const origin = publicOrigin(req);
  if (!authRequired() || !isProvider(provider)) return Response.redirect(`${origin}/login?error=provider_off`, 302);
  if (await methodSwitchedOff(provider)) return Response.redirect(`${origin}/login?error=method_off`, 302);
  const started = await begin(req, provider, safeNext(new URL(req.url).searchParams.get("next")), false);
  if ("error" in started) return Response.redirect(`${origin}/login?error=${started.error}`, 302);
  return redirectWithCookies(started.url, [started.cookie]);
}

export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!authRequired() || !isProvider(provider)) return fail(SIGN_IN_MESSAGE.provider_off, 404);
  if (!fromOurPages(req)) return fail("cross-site request refused", 403);
  if (await methodSwitchedOff(provider)) return fail(SIGN_IN_MESSAGE.method_off, 403);
  const WINDOW = 15 * 60;
  // Same budget as the password setup form (one key per address), reserved before the code is checked.
  const hold = await reserveAttempts(WINDOW, [[`setup:${throttleAddress(clientIp(req))}`, 10]]);
  if (!hold.granted) return tooMany(WINDOW);
  try {
    const body = await readJson<{ setupCode?: unknown }>(req, { setupCode: 1 });
    if (await isClaimed()) { await hold.release(); return fail(SIGN_IN_MESSAGE.already_claimed, 409); }
    if (!setupCodeOk(body.setupCode)) return fail(SIGN_IN_MESSAGE.setup_code, 400);
    await hold.release();
    const started = await begin(req, provider, "/", true);
    if ("error" in started) return fail(SIGN_IN_MESSAGE[started.error], started.error === "provider_off" ? 404 : 502);
    return new Response(JSON.stringify({ url: started.url }), { headers: { "content-type": "application/json", "set-cookie": started.cookie, "cache-control": "no-store" } });
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}

