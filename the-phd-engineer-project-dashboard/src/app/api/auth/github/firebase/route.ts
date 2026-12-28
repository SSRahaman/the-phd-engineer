import { fail, readJson, withBody } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { verifyIdToken } from "@/lib/auth/firebase";
import { clientIp, fromOurPages, jsonWithCookies, knownBrowserCookie, throttleAddress } from "@/lib/auth/http";
import { firebaseGithubClient, githubIdentity } from "@/lib/auth/providers";
import { startSession } from "@/lib/auth/sessions";
import { SIGN_IN_MESSAGE, signInWithProvider } from "@/lib/auth/signIn";
import { methodSwitchedOff } from "@/lib/auth/signInSettings";

// Login only. Never persist the popup's access token or grant a guest/owner claim here.
export async function POST(req: Request) {
  const client = firebaseGithubClient();
  if (!client || !authRequired()) return fail("GitHub sign-in is unavailable.", 409);
  if (!fromOurPages(req)) return fail("Cross-site request refused.", 403);
  if (await methodSwitchedOff("github")) return fail(SIGN_IN_MESSAGE.method_off, 403);
  return withBody(async () => {
    const { idToken, accessToken } = (await readJson<{ idToken?: unknown; accessToken?: unknown }>(req, { idToken: 1, accessToken: 1 }, 16 * 1024)) ?? {};
    if (typeof idToken !== "string" || typeof accessToken !== "string" || !/^[a-zA-Z0-9_.-]{8,1024}$/.test(accessToken))
      return fail("Start GitHub sign-in again.");
    const hold = await reserveAttempts(900, [[`github-popup:${throttleAddress(clientIp(req))}`, 40]]);
    if (!hold.granted) return tooMany(900);
    const proof = await verifyIdToken(idToken, client.projectId);
    if (!proof?.githubId || proof.signInProvider !== "github.com") return fail("GitHub sign-in could not be verified.", 401);
    // GitHub can keep the address private. Its verified emails endpoint is authoritative.
    const who = await githubIdentity(accessToken);
    if ("error" in who || who.subject !== proof.githubId) return fail("GitHub could not confirm this account. Try signing in again.", 401);
    await hold.release();
    const result = await signInWithProvider(req, who, { claim: false });
    if (!result.ok) return fail(SIGN_IN_MESSAGE[result.error], 403);
    const session = await startSession(result.user.id, req);
    return jsonWithCookies({ ok: true, ended: session.ended }, [session.setCookie, knownBrowserCookie(req, result.user.email)]);
  });
}
