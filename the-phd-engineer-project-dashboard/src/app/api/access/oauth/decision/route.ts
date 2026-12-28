import { BodyError, fail, json, notSwitch, notText, person, readJson } from "@/lib/api";
import { reserveAttempts, tooMany } from "@/lib/auth/audit";
import { decideAuthorize, readAuthorizeRequest } from "@/lib/auth/oauthServer";

/**
 * The answer to the consent screen at /oauth/authorize.
 * >>> The request is RE-VALIDATED here from its raw parameters — the page showed it, but the
 * page is the browser's; only what this handler checks itself is trusted.
 * >>> Throttled per person: at most 20 approvals an hour. Every approval becomes a grant that
 * lives up to 60 days (two live token rows), so without a limit one member could pile up
 * thousands of them — rows the owner's listings must read and the database must keep. A person
 * connecting their own apps approves a handful. The approval is reserved before the code is
 * written, so a parallel burst cannot pass the limit; a declined or invalid request gives it back.
 * >>> RULE: only `true` allows and only `false` declines, and a list of permissions is refused: it counted as none asked for,
 * and the app could write (#card1797).
 */
const WINDOW = 60 * 60;
const APPROVALS = 20;

export async function POST(req: Request) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const hold = await reserveAttempts(WINDOW, [[`consent:${p.userId ?? "local"}`, APPROVALS]]);
  if (!hold.granted) return tooMany(WINDOW, "You have approved too many app connections in the last hour");
  try {
    const { approve, ...body } = await readJson(req, { client_id: 1, redirect_uri: 1, state: 1, scope: 1, code_challenge: 1, code_challenge_method: 1, resource: 1, response_type: 1, approve: 1 });
    const wrong = notSwitch("approve", approve ?? null) ?? notText(body, ...Object.keys(body));
    if (wrong) { await hold.release(); return wrong; }
    const q: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") q[k] = v;
    q.response_type ??= "code";
    const check = await readAuthorizeRequest(q);
    if (!check.ok) {
      await hold.release();
      return check.redirect ? json({ redirect: check.redirect }) : fail(check.message, 400);
    }
    if (approve !== true) await hold.release();
    return json({ redirect: await decideAuthorize(check.request, p, approve === true) });
  } catch (e) {
    await hold.release();
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
}
