import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { decideAuthorize, readAuthorizeRequest } from "@/lib/auth/oauthServer";

/**
 * The answer to the consent screen at /oauth/authorize.
 * >>> The request is RE-VALIDATED here from its raw parameters — the page showed it, but the
 * page is the browser's; only what this handler checks itself is trusted.
 */
export async function POST(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  try {
    const body = await readJson<Record<string, unknown>>(req);
    const q: Record<string, string | undefined> = {};
    for (const k of ["client_id", "redirect_uri", "state", "scope", "code_challenge", "code_challenge_method", "resource", "response_type"]) {
      if (typeof body[k] === "string") q[k] = body[k] as string;
    }
    q.response_type ??= "code";
    const check = await readAuthorizeRequest(q);
    if (!check.ok) return check.redirect ? json({ redirect: check.redirect }) : fail(check.message, 400);
    return json({ redirect: await decideAuthorize(check.request, p, body.approve === true) });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
