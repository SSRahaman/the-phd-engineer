import "./quarterHour";
import { after, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The owner's sign-in controls (Access → Sign-in): which ways in are on, several browsers at once
  or one, how long a browser sign-in lasts — and who may see and end whose sign-ins.

  >>> WHY each rule has a test here: none of them shows on a screen when it breaks. A switched-off
  way in that still lets people in, an owner locked out of their own workspace, a member reading
  someone else's sessions — each is found as an incident, not as a red box.

  Runs on the memory store, and on the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
*/

const DATA = mkdtempSync(path.join(tmpdir(), "phd-signin-"));
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `si${Date.now().toString(36)}`;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = DATA;
process.env.PHD_SECRET = "test-secret-for-sign-in-controls";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "SIGN-IN-CTRL";
// Google is set up (made-up values; nothing is sent anywhere: `fetch` is replaced below). GitHub is not.
process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client.apps.example";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-client-secret";
delete process.env.GITHUB_OAUTH_CLIENT_ID;
delete process.env.GITHUB_OAUTH_CLIENT_SECRET;

const settingsLib = await import("../src/lib/auth/signInSettings");
const {
  DEFAULT_SIGN_IN, activeMethods, applyPatch, changeSignInSettings, describeChange, forgetSignInSettings, getSignInSettings, lockoutProblem,
  normalizeSettings, sessionLimit,
} = settingsLib;
/** Whatever is stored, it is this from now on. */
const saveSignInSettings = (next: typeof DEFAULT_SIGN_IN, by: string) => changeSignInSettings(by, () => next);
const { findSession, listSessions } = await import("../src/lib/auth/sessions");
const { hashPassword } = await import("../src/lib/auth/crypto");
const { createUser, findUserByEmail, patchUser } = await import("../src/lib/auth/users");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { sealEnvelope } = await import("../src/lib/auth/http");
const { listAudit } = await import("../src/lib/auth/audit");
const { mintToken, findTokenByTid } = await import("../src/lib/auth/tokens");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const { authenticateRequest } = await import("../src/lib/auth/authenticate");
const { describeSignIn } = await import("../src/lib/auth/signInCheck");
const { withEndedNotice, readEndedNotice, withoutEndedNotice, endedNoticeText } = await import("../src/lib/auth/endedNotice");
const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const join = await import("../src/app/api/auth/join/route");
const state = await import("../src/app/api/auth/state/route");
const start = await import("../src/app/api/auth/[provider]/start/route");
const callback = await import("../src/app/api/auth/[provider]/callback/route");
const signInRoute = await import("../src/app/api/access/sign-in/route");
const sessionsRoute = await import("../src/app/api/access/sessions/route");
const oneSessionRoute = await import("../src/app/api/access/sessions/[sid]/route");
const invitesRoute = await import("../src/app/api/access/invites/route");
const { getDocStore, resetStores } = await import("../src/lib/store");
after(() => { resetStores(); rmSync(DATA, { recursive: true, force: true }); });

const SITE = "https://phd.example.com";
const OWNER = { email: "owner@signin.example", password: "the owner's own long password", name: "Owner" };
const MEMBER = { email: "member@signin.example", password: "the member's own long password", name: "Member" };

/* ── helpers ──────────────────────────────────────────────────────────────────────────────── */

let nextIp = 1;
/** Each sign-in from its own address, so the throttles never get in the way of what is tested. */
const signIn = (who: { email: string; password: string }, ip = `10.9.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`) => login.POST(new Request(`${SITE}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": ip, "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Chrome/130" },
  body: JSON.stringify({ email: who.email, password: who.password }),
}));
const sessionCookie = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("phd_session="))!;
const cookieValue = (c: string) => decodeURIComponent(c.slice("phd_session=".length));

async function principalHeader(email: string, kind: "user" | "token" = "user"): Promise<string> {
  const u = (await findUserByEmail(email))!;
  return signPrincipal({
    kind, userId: u.id, name: u.name, email: u.email, role: u.role,
    scopes: u.role === "owner" ? ["read", "write", "admin"] : ["read", "write"], tokenId: kind === "token" ? "tok_x" : null, deviceId: null,
  });
}
const as = (header: string, method: string, url: string, body?: unknown) => new Request(`${SITE}${url}`, {
  method, headers: { [PRINCIPAL_HEADER]: header, ...(body === undefined ? {} : { "content-type": "application/json" }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const putSettings = async (header: string, body: unknown) => signInRoute.PUT(as(header, "PUT", "/api/access/sign-in", body));

/** Reset to the defaults between tests, straight into the store (no lock-out check: that is what some tests are about). */
beforeEach(async () => {
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, methods: { ...DEFAULT_SIGN_IN.methods } }, "test");
});

/* ── the owner and a member exist before anything else ─────────────────────────────────────── */

test("set up: an owner with a password and a member with a password", async () => {
  const claim = await setup.POST(new Request(`${SITE}/api/auth/setup`, {
    method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.8.0.1" },
    body: JSON.stringify({ setupCode: "SIGN-IN-CTRL", ...OWNER }),
  }));
  assert.equal(claim.status, 200, await claim.clone().text());
  assert.ok(await createUser({ email: MEMBER.email, name: MEMBER.name, role: "member", passwordHash: await hashPassword(MEMBER.password) }));
});

/* ── the pure rules ───────────────────────────────────────────────────────────────────────── */

test("stored settings: anything missing or out of bounds reads as its default", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SIGN_IN);
  assert.deepEqual(normalizeSettings({ methods: { password: false, google: "yes" }, sessionDays: 400, maxSessions: 1, multipleSessions: 0 }), {
    methods: { password: false, google: true, github: true }, multipleSessions: true, maxSessions: null, sessionDays: 30,
  });
  assert.equal(normalizeSettings({ sessionDays: 7.5 }).sessionDays, 30, "a fraction of a day is not a lifetime");
  assert.equal(sessionLimit({ ...DEFAULT_SIGN_IN, multipleSessions: false, maxSessions: 5 }), 1, "one at a time wins over a stale limit");
  assert.equal(sessionLimit({ ...DEFAULT_SIGN_IN, maxSessions: 5 }), 5);
  assert.equal(sessionLimit(DEFAULT_SIGN_IN), null);
});

test("a change is checked field by field: bounds, unknown methods, a provider that is not set up", () => {
  const configured = (m: string) => m !== "github";
  const bad = (body: unknown) => { const r = applyPatch(DEFAULT_SIGN_IN, body, configured); assert.ok("error" in r, JSON.stringify(body)); return r.error; };
  assert.match(bad({}), /nothing to change/);
  assert.match(bad([]), /JSON object/);
  assert.match(bad({ methods: { passkey: true } }), /ways to sign in does not exist\. There are password, google, github\. Nothing was saved\.$/);
  for (const strange of [{ multiSessions: false }, { maxSession: 3 }, { methods: { google: false }, days: 7 }]) assert.match(bad({ sessionDays: 7, ...strange }), /settings does not exist\. There are methods, multipleSessions, maxSessions, sessionDays\. Nothing was saved\.$/);
  assert.match(bad({ methods: { google: "off" } }), /true or false/);
  assert.match(bad({ sessionDays: 0 }), /from 1 to 90/);
  assert.match(bad({ sessionDays: 91 }), /from 1 to 90/);
  assert.match(bad({ sessionDays: "30" }), /from 1 to 90/);
  assert.match(bad({ maxSessions: 1 }), /from 2 to 50/);
  assert.match(bad({ maxSessions: 51 }), /from 2 to 50/);
  assert.match(bad({ multipleSessions: "no" }), /true or false/);
  // GitHub is not set up: it can be switched off ahead of time, and on again only once set up.
  const off = applyPatch(DEFAULT_SIGN_IN, { methods: { github: false } }, configured);
  assert.ok("next" in off && off.next.methods.github === false);
  if ("next" in off) assert.match((applyPatch(off.next, { methods: { github: true } }, configured) as { error: string }).error, /GitHub sign-in is not set up yet/);
  const ok = applyPatch(DEFAULT_SIGN_IN, { maxSessions: null, sessionDays: 1, multipleSessions: false }, configured);
  assert.ok("next" in ok);
  if ("next" in ok) {
    assert.deepEqual([ok.next.sessionDays, ok.next.multipleSessions, ok.next.maxSessions], [1, false, null]);
    assert.equal(describeChange(DEFAULT_SIGN_IN, ok.next), "one browser at a time, a sign-in lasts 1 day");
  }
});

test("the last way in the owner can use cannot be switched off", () => {
  const configured = (m: string) => m !== "github";
  const withPassword = { passwordHash: "x", googleSub: null, githubId: null };
  const withGoogle = { passwordHash: null, googleSub: "g-1", githubId: null };
  const s = (methods: Partial<Record<"password" | "google" | "github", boolean>>) => ({ ...DEFAULT_SIGN_IN, methods: { ...DEFAULT_SIGN_IN.methods, ...methods } });
  assert.match(lockoutProblem(s({ password: false, google: false }), withPassword, configured)!, /At least one way of signing in must stay on/);
  // GitHub is switched on but not set up: it does not count as a way in.
  assert.match(lockoutProblem(s({ password: false, google: false, github: true }), withPassword, configured)!, /At least one way/);
  assert.match(lockoutProblem(s({ password: false }), withPassword, configured)!, /You would not be able to sign in again: you sign in with Email and password/);
  assert.equal(lockoutProblem(s({ google: false }), withPassword, configured), null);
  assert.equal(lockoutProblem(s({ password: false }), withGoogle, configured), null, "an owner linked to Google may turn passwords off");
  assert.match(lockoutProblem(s({ google: false }), withGoogle, configured)!, /you sign in with Google/);
});

test("if the environment loses the last switched-on provider, email and password counts as on again", () => {
  const passwordOff = { ...DEFAULT_SIGN_IN, methods: { password: false, google: true, github: false } };
  assert.deepEqual(activeMethods(passwordOff, (m) => m !== "github"), { on: { password: false, google: true, github: false }, fallback: false });
  assert.deepEqual(activeMethods(passwordOff, (m) => m === "password"), { on: { password: true, google: false, github: false }, fallback: true });
});

test("the sign-in notice: added to the landing address, read once, taken off, never for zero", () => {
  assert.equal(withEndedNotice("/", 0), "/");
  assert.equal(withEndedNotice("/projects?tab=board#c-1", 2), "/projects?tab=board&signed_out=2#c-1");
  assert.equal(readEndedNotice("?tab=board&signed_out=2"), 2);
  for (const q of ["", "?signed_out=0", "?signed_out=-1", "?signed_out=abc", "?signed_out=99999"]) assert.equal(readEndedNotice(q), null, q);
  assert.equal(withoutEndedNotice("https://phd.example.com/projects?tab=board&signed_out=2#c-1"), "/projects?tab=board#c-1");
  assert.match(endedNoticeText(1), /signed out of 1 other browser,/);
});

test("Settings → Cloud names the ways in that are on, those switched off and those not set up", async () => {
  const configured = (m: string) => m !== "github";
  const one = describeSignIn({ ...DEFAULT_SIGN_IN, methods: { password: true, google: false, github: true }, multipleSessions: false, sessionDays: 7 }, configured);
  assert.equal(one.state, "ok");
  assert.equal(one.detail, "On: Email and password. Switched off in Access → Sign-in: Google. Not set up: GitHub (optional; Access → Sign-in says how). One browser per person at a time; a sign-in lasts 7 days.");
  const lost = describeSignIn({ ...DEFAULT_SIGN_IN, methods: { password: false, google: false, github: true } }, configured);
  assert.equal(lost.state, "warn", "no switched-on way in is set up: email and password is on, and the owner is told");
  assert.match(lost.detail, /On: Email and password\./);
  assert.ok(lost.fix);
  // The real self-check carries the line.
  const { cloudStatus } = await import("../src/lib/cloudStatus");
  const status = await cloudStatus({ req: new Request(`${SITE}/api/cloud/status`) });
  const line = status.checks.find((c) => c.id === "providers")!;
  assert.match(line.detail, /^On: Email and password, Google\. Not set up: GitHub/);
});

/* ── a switched-off way in is refused where people come in ───────────────────────────────── */

test("password sign-in switched off: the login route refuses before counting or checking, and joining with a password is refused", async () => {
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, methods: { password: false, google: true, github: true } }, "test");
  // 50 tries from one address: every one is "switched off", none is a guess (no 429).
  const statuses = new Set<number>();
  for (let i = 0; i < 50; i++) {
    const r = await signIn(OWNER, "10.7.0.1");
    statuses.add(r.status);
    if (i === 0) {
      const body = await r.json() as { code: string; error: string };
      assert.equal(body.code, "method_off");
      assert.match(body.error, /turned off for this workspace/);
      assert.equal(r.headers.getSetCookie().length, 0, "no cookie");
    }
  }
  assert.deepEqual([...statuses], [403]);
  // Refused before anything is read: not even the body.
  const garbled = await login.POST(new Request(`${SITE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.7.0.3" }, body: "{not json" }));
  assert.equal(garbled.status, 403);
  // The same answer for an address with no account.
  const ghost = await signIn({ email: "nobody@signin.example", password: "whatever it is" });
  assert.equal((await ghost.json() as { code: string }).code, "method_off");

  // An invitation link cannot be used to make a password that could not be used again.
  const owner = await principalHeader(OWNER.email);
  const inv = await invitesRoute.POST(as(owner, "POST", "/api/access/invites", { email: "invited@signin.example", role: "member" }));
  assert.equal(inv.status, 201, await inv.clone().text());
  const code = new URL((await inv.json() as { link: string }).link).searchParams.get("invite")!;
  const joined = await join.POST(new Request(`${SITE}/api/auth/join`, {
    method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.7.0.2" },
    body: JSON.stringify({ code, name: "Invited", password: "a long enough password" }),
  }));
  assert.equal(joined.status, 403);
  assert.equal(await findUserByEmail("invited@signin.example"), null, "no account was made");

  // What the sign-in page is told.
  const st = await (await state.GET(new Request(`${SITE}/api/auth/state`))).json() as { providers: Record<string, boolean> };
  assert.deepEqual(st.providers, { password: false, google: true, github: false }, "GitHub is not set up; password is switched off");

  // On again: the owner signs in.
  await saveSignInSettings(DEFAULT_SIGN_IN, "test");
  assert.equal((await signIn(OWNER)).status, 200);
});

const GOOGLE_SUB = "google-subject-of-the-owner";
let fetched: string[] = [];
const realFetch = globalThis.fetch;
/** Google's two endpoints, answered here: a token for any code, and the owner's verified profile. */
function fakeGoogle() {
  fetched = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    fetched.push(url);
    if (url.startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "made-up-access" }), { headers: { "content-type": "application/json" } });
    if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return new Response(JSON.stringify({ sub: GOOGLE_SUB, email: OWNER.email, email_verified: true, name: "Owner" }), { headers: { "content-type": "application/json" } });
    }
    return new Response("not here", { status: 404 });
  }) as typeof fetch;
}
after(() => { globalThis.fetch = realFetch; });

/** The provider sends the browser back with a code; the browser carries the sealed state from the start. */
const comeBack = (provider: string) => {
  const sealed = sealEnvelope("oauth-state", { p: provider, s: "state-123", v: "verifier-456", n: "/projects", c: false }, 600);
  return callback.GET(new Request(`${SITE}/api/auth/${provider}/callback?code=provider-code&state=state-123`, {
    headers: { cookie: `phd_oauth=${encodeURIComponent(sealed)}`, "x-forwarded-for": "10.6.0.1" },
  }), { params: Promise.resolve({ provider }) });
};

test("Google switched off: the start refuses, and a sign-in already at Google is refused at the callback before its code is used", async () => {
  fakeGoogle();
  // On: the start sends the browser to Google, and the callback signs the owner in (and links Google).
  const go = await start.GET(new Request(`${SITE}/api/auth/google/start`), { params: Promise.resolve({ provider: "google" }) });
  assert.equal(go.status, 302);
  assert.match(go.headers.get("location")!, /^https:\/\/accounts\.google\.com\//);
  const ok = await comeBack("google");
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get("location"), `${SITE}/projects`);
  assert.ok(sessionCookie(ok), "signed in");
  assert.equal((await findUserByEmail(OWNER.email))!.googleSub, GOOGLE_SUB);

  await saveSignInSettings({ ...DEFAULT_SIGN_IN, methods: { password: true, google: false, github: true } }, "test");
  fetched = [];
  const refusedStart = await start.GET(new Request(`${SITE}/api/auth/google/start`), { params: Promise.resolve({ provider: "google" }) });
  assert.equal(refusedStart.headers.get("location"), `${SITE}/login?error=method_off`);
  const refusedClaim = await start.POST(new Request(`${SITE}/api/auth/google/start`, {
    method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.6.0.2" }, body: JSON.stringify({ setupCode: "SIGN-IN-CTRL" }),
  }), { params: Promise.resolve({ provider: "google" }) });
  assert.equal(refusedClaim.status, 403);
  const refused = await comeBack("google");
  assert.equal(refused.headers.get("location"), `${SITE}/login?error=method_off`);
  assert.equal(refused.headers.getSetCookie().some((c) => c.startsWith("phd_session=")), false, "no session");
  assert.deepEqual(fetched, [], "Google was not asked anything: the code was never traded");
});

/* ── the settings route: admins only, and never a lock-out ─────────────────────────────────── */

test("only a signed-in admin reads or changes the sign-in settings; a member and a token are refused", async () => {
  const member = await principalHeader(MEMBER.email);
  const ownerToken = await principalHeader(OWNER.email, "token");
  assert.equal((await signInRoute.GET(as(member, "GET", "/api/access/sign-in"))).status, 403);
  assert.equal((await putSettings(member, { methods: { google: false } })).status, 403);
  const byToken = await putSettings(ownerToken, { methods: { google: false } });
  assert.equal(byToken.status, 403);
  assert.equal((await byToken.json() as { code: string }).code, "person_required");
  forgetSignInSettings();
  assert.equal((await getSignInSettings()).methods.google, true, "nothing changed");
});

test("the server refuses a change that would lock the owner out, and records the ones it makes", async () => {
  const owner = await principalHeader(OWNER.email);
  // The owner signs in with a password and (since the test above) Google.
  await patchUser((await findUserByEmail(OWNER.email))!.id, { googleSub: null });
  const off = await putSettings(owner, { methods: { password: false } });
  assert.equal(off.status, 409, "Google is not linked to this owner, so passwords are their only way in");
  assert.equal((await off.json() as { code: string }).code, "lockout");
  const both = await putSettings(owner, { methods: { password: false, google: false } });
  assert.equal(both.status, 409);
  const notSetUp = await putSettings(owner, { methods: { github: false } });
  assert.equal(notSetUp.status, 200, "switching a provider off ahead of time is fine");
  const githubOn = await putSettings(owner, { methods: { github: true } });
  assert.equal(githubOn.status, 400);
  assert.match((await githubOn.json() as { error: string }).error, /not set up yet/);

  // Linked to Google: now passwords can go.
  await patchUser((await findUserByEmail(OWNER.email))!.id, { googleSub: GOOGLE_SUB });
  const r = await putSettings(owner, { methods: { password: false }, sessionDays: 14, multipleSessions: true, maxSessions: 3 });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json() as { settings: { sessionDays: number }; methods: Array<{ id: string; on: boolean; configured: boolean; yours: boolean; redirectUri: string | null; setUp: string | null }> };
  assert.equal(body.settings.sessionDays, 14);
  const by = Object.fromEntries(body.methods.map((m) => [m.id, m]));
  assert.deepEqual([by.password.on, by.google.on, by.github.on], [false, true, false]);
  assert.equal(by.google.yours, true);
  assert.equal(by.github.redirectUri, `${SITE}/api/auth/github/callback`, "the address to register with GitHub");
  assert.match(by.github.setUp!, /GITHUB_OAUTH_CLIENT_ID/);
  assert.doesNotMatch(JSON.stringify(body), /test-client-secret/, "no secret is ever answered");
  await new Promise((resolve) => setTimeout(resolve, 50)); // the audit line is written after the answer
  const line = (await listAudit(20)).find((e) => e.event === "signin.settings");
  assert.ok(line, "the change is in the audit trail");
  assert.equal(line!.detail, "Email and password off, up to 3 browsers at once, a sign-in lasts 14 days");
});

test("two owners change two settings, in the same moment or on two servers: both changes stay (#card1566)", async () => {
  const owner = await principalHeader(OWNER.email), docs = await getDocStore();
  const change = async (body: unknown) => { const r = await putSettings(owner, body); assert.equal(r.status, 200, await r.clone().text()); };
  const now = async () => { forgetSignInSettings(); const s = await getSignInSettings(); return [s.methods.google, s.sessionDays, s.multipleSessions]; };

  // The other owner saves after this change has read the settings and before it writes them.
  const held = (["set", "patch"] as const).map((method) => {
    const real = (docs[method] as (...a: unknown[]) => Promise<unknown>).bind(docs);
    return mock.method(docs, method, (async (...a: unknown[]) => { held.forEach((m) => m.mock.restore()); await change({ methods: { google: false } }); return real(...a); }) as never);
  });
  await change({ sessionDays: 7 });
  assert.deepEqual(await now(), [false, 7, true]);

  // The other owner saves on another server. This one still holds the settings from before.
  const cache = globalThis as unknown as { __phdSignIn?: unknown }, before = cache.__phdSignIn;
  await change({ sessionDays: 14 });
  cache.__phdSignIn = before;
  await change({ multipleSessions: false });
  assert.deepEqual(await now(), [false, 14, false]);
});

test("switching a way in off keeps the sign-ins already made", async () => {
  const r = await signIn(OWNER);
  assert.equal(r.status, 200);
  const cookie = cookieValue(sessionCookie(r));
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, methods: { password: false, google: true, github: true } }, "test");
  assert.ok(await findSession(cookie), "the browser that signed in with a password stays signed in");
});

/* ── several browsers at once, or one ─────────────────────────────────────────────────────── */

async function endEverySession(email: string) {
  const docs = await getDocStore();
  const id = (await findUserByEmail(email))!.id;
  for (const s of await docs.query("sessions", { where: [["userId", "==", id]] })) await docs.delete("sessions", s.id);
}

test("one browser at a time: a new sign-in ends the others, says so, and leaves device and API tokens alone", async () => {
  await endEverySession(MEMBER.email);
  const memberId = (await findUserByEmail(MEMBER.email))!.id;
  const device = await mintToken({ kind: "device", name: "Laptop", userId: memberId, scopes: ["read", "write"], deviceId: "dev_1", ttlMs: 86_400_000 });
  const key = await mintToken({ kind: "api", name: "CI", userId: memberId, scopes: ["read"], ttlMs: null });

  const first = await signIn(MEMBER);
  const second = await signIn(MEMBER);
  assert.equal((await second.clone().json() as { ended: number }).ended, 0, "several at once is the default");
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, multipleSessions: false }, "test");
  const third = await signIn(MEMBER);
  assert.equal(third.status, 200);
  assert.equal((await third.json() as { ended: number }).ended, 2, "the answer says how many were ended");
  assert.equal(await findSession(cookieValue(sessionCookie(first))), null);
  assert.equal(await findSession(cookieValue(sessionCookie(second))), null);
  assert.ok(await findSession(cookieValue(sessionCookie(third))), "the new one stays");
  assert.equal((await findTokenByTid(device.token.tid))?.revokedAt, null, "the device token still works");
  assert.equal((await findTokenByTid(key.token.tid))?.revokedAt, null, "the API token still works");
  // A browser that had already authenticated loses it too (its cached principal is forgotten).
  evictAllCredentials();
  assert.equal(await authenticateRequest(new Request(`${SITE}/`, { headers: { cookie: sessionCookie(first) } })), null);
});

test("at most three at once: the least recently used are ended, whoever signs in", async () => {
  await endEverySession(MEMBER.email);
  const docs = await getDocStore();
  const { sessionIdFor } = await import("../src/lib/auth/sessions");
  // Seven browsers signed in while there was no limit, each last used a different number of minutes ago.
  const cookies: string[] = [];
  for (let i = 0; i < 7; i++) cookies.push(cookieValue(sessionCookie(await signIn(MEMBER))));
  const minutesAgo = [50, 3, 70, 10, 90, 30, 60];
  for (let i = 0; i < 7; i++) await docs.patch("sessions", sessionIdFor(cookies[i]), { lastSeenAt: new Date(Date.now() - minutesAgo[i] * 60_000).toISOString() });
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, multipleSessions: true, maxSessions: 3 }, "test");
  const next = await signIn(MEMBER);
  assert.equal((await next.json() as { ended: number }).ended, 5, "seven and the new one, down to three");
  const kept = [];
  for (let i = 0; i < 7; i++) if (await findSession(cookies[i])) kept.push(minutesAgo[i]);
  assert.deepEqual(kept.sort((a, b) => a - b), [3, 10], "the two used most recently stay, beside the new one");
  assert.equal((await listSessions((await findUserByEmail(MEMBER.email))!.id)).length, 3);
});

test("a provider sign-in over the limit lands with the notice on its address", async () => {
  fakeGoogle();
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, multipleSessions: false }, "test");
  await signIn(OWNER);
  const r = await comeBack("google");
  assert.equal(r.headers.get("location"), `${SITE}/projects?signed_out=1`);
});

/* ── how long a sign-in lasts ─────────────────────────────────────────────────────────────── */

test("a sign-in lasts the set number of days from when it was made, and a shorter setting ends older ones", async () => {
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, sessionDays: 7 }, "test");
  const r = await signIn(MEMBER);
  const header = r.headers.getSetCookie().find((c) => c.startsWith("phd_session="))!;
  assert.match(header, /Max-Age=604800(;|$)/, "the cookie ends after 7 days");
  const cookie = cookieValue(sessionCookie(r));
  const { sessionIdFor } = await import("../src/lib/auth/sessions");
  const docs = await getDocStore();
  const id = sessionIdFor(cookie);
  const row = (await docs.get<{ createdAt: string; expiresAt: string }>("sessions", id))!;
  assert.equal(Date.parse(row.expiresAt) - Date.parse(row.createdAt), 7 * 86_400_000);
  // Made three days ago. Still fine under 7 days; ended at once under 1 day.
  await docs.patch("sessions", id, { createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
  assert.ok(await findSession(cookie));
  await saveSignInSettings({ ...DEFAULT_SIGN_IN, sessionDays: 1 }, "test");
  assert.equal(await findSession(cookie), null);
  // Using a session does not move its end.
  const { touchSession } = await import("../src/lib/auth/sessions");
  await touchSession(id);
  assert.equal((await docs.get<{ expiresAt: string }>("sessions", id))!.expiresAt, row.expiresAt);
});

/* ── whose sign-ins a person may see and end ─────────────────────────────────────────────── */

test("a member sees and ends only their own sign-ins; an admin sees and ends anyone's", async () => {
  await endEverySession(MEMBER.email);
  await endEverySession(OWNER.email);
  const memberSignIn = sessionCookie(await signIn(MEMBER));
  const ownerSignIn = sessionCookie(await signIn(OWNER));
  const member = await principalHeader(MEMBER.email);
  const owner = await principalHeader(OWNER.email);
  const ownerId = (await findUserByEmail(OWNER.email))!.id;
  const memberId = (await findUserByEmail(MEMBER.email))!.id;

  const list = async (header: string, query = "") => sessionsRoute.GET(as(header, "GET", `/api/access/sessions${query}`));
  const mine = await (await list(member)).json() as { sessions: Array<{ sid: string }> };
  assert.equal(mine.sessions.length, 1);
  const ownersSid = ((await (await list(owner)).json()) as { sessions: Array<{ sid: string }> }).sessions[0].sid;

  // A member asking for the owner's: refused, whether the id exists or not.
  assert.equal((await list(member, `?user=${ownerId}`)).status, 403);
  assert.equal((await list(member, "?user=u_nobody")).status, 403);
  assert.equal((await sessionsRoute.DELETE(as(member, "DELETE", `/api/access/sessions?user=${ownerId}`))).status, 403);
  assert.equal((await oneSessionRoute.DELETE(as(member, "DELETE", `/api/access/sessions/${ownersSid}?user=${ownerId}`), { params: Promise.resolve({ sid: ownersSid }) })).status, 403);
  // Knowing the public id is not enough without `user` either: it is looked up among the member's own.
  assert.equal((await oneSessionRoute.DELETE(as(member, "DELETE", `/api/access/sessions/${ownersSid}`), { params: Promise.resolve({ sid: ownersSid }) })).status, 404);
  assert.ok(await findSession(cookieValue(ownerSignIn)), "the owner is still signed in");
  // With their own id it is their own.
  assert.equal((await list(member, `?user=${memberId}`)).status, 200);

  // The admin: lists the member's, ends one, then all.
  const theirs = await (await list(owner, `?user=${memberId}`)).json() as { sessions: Array<{ sid: string; current: boolean }> };
  assert.equal(theirs.sessions.length, 1);
  assert.equal(theirs.sessions[0].current, false);
  assert.equal((await list(owner, "?user=u_nobody")).status, 404);
  const endOne = await oneSessionRoute.DELETE(as(owner, "DELETE", `/api/access/sessions/${theirs.sessions[0].sid}?user=${memberId}`), { params: Promise.resolve({ sid: theirs.sessions[0].sid }) });
  assert.equal(endOne.status, 200);
  assert.equal(await findSession(cookieValue(memberSignIn)), null);
  await signIn(MEMBER);
  await signIn(MEMBER);
  const endAll = await sessionsRoute.DELETE(as(owner, "DELETE", `/api/access/sessions?user=${memberId}`));
  assert.equal((await endAll.json() as { ended: number }).ended, 2);
  assert.equal((await listSessions(memberId)).length, 0);
  assert.ok(await findSession(cookieValue(ownerSignIn)), "ending a member's sign-ins leaves the admin's own");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const events = (await listAudit(50)).map((e) => e.event);
  assert.ok(events.includes("session.end") && events.includes("session.end_all"), "both are in the audit trail");
});
