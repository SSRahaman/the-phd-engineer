import { BodyError, fail, json, person, readJson } from "@/lib/api";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { publish } from "@/lib/live";
import { audit } from "@/lib/auth/audit";
import { callbackUrl } from "@/lib/auth/providers";
import {
  METHOD_LABEL, SESSION_DAYS, SESSION_LIMIT, SIGN_IN_METHODS, activeMethods, applyPatch, changeSignInSettings, configuredNow,
  describeChange, getSignInSettings, lockoutProblem, setUpHint, usableBy, type SignInSettings,
} from "@/lib/auth/signInSettings";
import { getUser, type User } from "@/lib/auth/users";

/**
 * How people may sign in (admin): which ways in are on, several browsers at once or one, and how
 * long a browser sign-in lasts. The rules are in lib/auth/signInSettings.ts.
 *
 * GET  the settings, and for each way in whether it is set up, on, and one the asking owner can use
 * PUT  `{ methods?: { password?, google?, github? }, multipleSessions?, maxSessions?, sessionDays? }`
 *
 * >>> RULE: a person with the admin permission, never a token (`person`, like every route here).
 * >>> RULE: the server refuses a change that would lock the owner making it out (409), whatever
 * the page offered: the page's disabled switch is a courtesy.
 * >>> Turning a way in off ends nobody's sign-in; the owner ends those per person (People).
 */

function answer(req: Request, s: SignInSettings, me: User | null) {
  const { on, fallback } = activeMethods(s);
  const origin = publicOrigin(req);
  return {
    settings: s,
    fallback,
    methods: SIGN_IN_METHODS.map((m) => ({
      id: m,
      label: METHOD_LABEL[m],
      /** the owner's switch */
      switchedOn: s.methods[m],
      configured: configuredNow(m),
      /** a way in right now */
      on: on[m],
      /** the asking owner could sign in this way */
      yours: me ? usableBy(me, m) : false,
      redirectUri: m === "password" ? null : callbackUrl(origin, m),
      setUp: m === "password" || configuredNow(m) ? null : setUpHint(m),
    })),
    bounds: { sessionDays: SESSION_DAYS, maxSessions: SESSION_LIMIT },
  };
}

export async function GET(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  if (!authRequired() || !p.userId) return fail("sign-in is not turned on for this dashboard", 409);
  return json(answer(req, await getSignInSettings(), await getUser(p.userId)));
}

export async function PUT(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  if (!authRequired() || !p.userId) return fail("sign-in is not turned on for this dashboard", 409);
  const me = await getUser(p.userId);
  if (!me) return fail("unauthorized", 401);
  let body: unknown;
  try {
    body = await readJson(req, { methods: 1, multipleSessions: 1, maxSessions: 1, sessionDays: 1 });
  } catch (e) {
    if (e instanceof BodyError) return fail(e.message, e.status);
    throw e;
  }
  let refused = null as Response | null, change = "";
  await changeSignInSettings(p.name, (cur) => {
    const changed = applyPatch(cur, body);
    const problem = "error" in changed ? null : lockoutProblem(changed.next, me);
    refused = "error" in changed ? fail(changed.error) : problem ? json({ error: problem, code: "lockout" }, 409) : null;
    if (refused || "error" in changed) return null;
    change = describeChange(cur, changed.next);
    return changed.next;
  });
  if (refused) return refused;
  audit("signin.settings", { actor: p.name, userId: p.userId, detail: change });
  publish({ area: "access", action: "update", projectId: null, entityId: "sign-in", by: p.name });
  return json(answer(req, await getSignInSettings(), me));
}
