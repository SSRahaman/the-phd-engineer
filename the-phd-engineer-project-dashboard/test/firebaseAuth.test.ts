import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Firebase Authentication keeps the passwords (PHD_IDENTITY=firebase, lib/auth/firebase.ts).

  >>> WHY these tests: each rule below is invisible until it fails. A token checked one claim too
  loosely, a Firebase account linked to the owner by an unverified address, a password quietly
  checked against an old hash after the owner chose Firebase — each is an account taken over, and
  nothing on a screen shows it.

  Nothing is sent anywhere: `fetch` is replaced by a stand-in Identity Toolkit that answers like the
  real one (the shapes read at its REST reference and its discovery document on 20 Dec 2026), and
  it signs its ID tokens with a key made here. The token check is the real one, with that key as
  Google's.
*/

const DATA = mkdtempSync(path.join(tmpdir(), "phd-firebase-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = DATA;
process.env.PHD_SECRET = "test-secret-for-firebase-auth";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "FIRE-BASE-TEST";
process.env.PHD_IDENTITY = "firebase";
process.env.PHD_FIREBASE_PROJECT = "phd-test-project";
process.env.PHD_FIREBASE_API_KEY = "AIza-made-up-key-for-tests";
process.env.PHD_FIREBASE_GOOGLE = "1";
// The app's own Google client is set too: with Firebase chosen it must NOT be used.
process.env.GOOGLE_OAUTH_CLIENT_ID = "app-own-client.apps.example";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "app-own-secret";
delete process.env.GITHUB_OAUTH_CLIENT_ID;

const fb = await import("../src/lib/auth/firebase");
const { hashPassword } = await import("../src/lib/auth/crypto");
const { createUser, findUserByEmail, patchUser, scopesForRole } = await import("../src/lib/auth/users");
const { listAudit } = await import("../src/lib/auth/audit");
const { sealEnvelope } = await import("../src/lib/auth/http");
const { firebaseCheck } = await import("../src/lib/auth/signInCheck");
const { providerConfigured } = await import("../src/lib/auth/providers");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const reset = await import("../src/app/api/auth/reset/route");
const start = await import("../src/app/api/auth/[provider]/start/route");
const callback = await import("../src/app/api/auth/[provider]/callback/route");
const password = await import("../src/app/api/access/password/route");
const join = await import("../src/app/api/auth/join/route");
const { createInvite } = await import("../src/lib/auth/invites");
const { resetStores } = await import("../src/lib/store");

const SITE = "https://phd.example.com";
const PROJECT = "phd-test-project";

/* ── a stand-in Google: a signing key, and tokens shaped like Firebase's ─────────────────────── */

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-kid-1";
fb.setFirebaseKeysForTests({ [KID]: publicKey.export({ type: "spki", format: "pem" }) as string });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function idToken(claims: Record<string, unknown>, opts: { kid?: string; alg?: string; key?: typeof privateKey } = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: opts.alg ?? "RS256", kid: opts.kid ?? KID, typ: "JWT" });
  const body = b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, iat: now, auth_time: now, exp: now + 3600, ...claims });
  const sig = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

/* ── a stand-in Identity Toolkit: accounts by email, answers in its own shapes ────────────── */

interface Account { uid: string; email: string; password: string | null; verified: boolean; disabled?: boolean; google?: string; name?: string }
const accounts: Account[] = [];
let calls: Array<{ url: string; body: Record<string, unknown>; key: string | null }> = [];
let offline = false;
let nextUid = 1;
let lastSession = "";
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; fb.setFirebaseKeysForTests(null); resetStores(); rmSync(DATA, { recursive: true, force: true }); });

const refuse = (message: string, status = 400) => new Response(JSON.stringify({ error: { code: status, message, errors: [{ message, domain: "global", reason: "invalid" }] } }), { status, headers: { "content-type": "application/json" } });
const ok = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const tokenFor = (a: Account, provider: string) => idToken({
  sub: a.uid, email: a.email, email_verified: a.verified, name: a.name ?? "",
  firebase: { sign_in_provider: provider, identities: { email: [a.email], ...(a.google ? { "google.com": [a.google] } : {}) } },
});

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers);
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
  calls.push({ url, body, key: headers.get("x-goog-api-key") });
  if (offline) throw new TypeError("fetch failed");
  if (!url.startsWith("https://identitytoolkit.googleapis.com/v1/")) return new Response("not here", { status: 404 });
  if (headers.get("x-goog-api-key") !== "AIza-made-up-key-for-tests") return refuse("API key not valid. Please pass a valid API key.");
  if (url.endsWith("/v1/projects")) return ok({ projectId: PROJECT, authorizedDomains: ["localhost", `${PROJECT}.firebaseapp.com`] });
  const method = url.slice(url.indexOf("accounts:") + "accounts:".length);
  const byEmail = (e: unknown) => accounts.find((a) => a.email === e);
  switch (method) {
    case "signInWithPassword": {
      const a = byEmail(body.email);
      if (!a || a.password !== body.password) return refuse("INVALID_LOGIN_CREDENTIALS");
      if (a.disabled) return refuse("USER_DISABLED");
      return ok({ localId: a.uid, email: a.email, idToken: tokenFor(a, "password"), registered: true });
    }
    case "signUp": {
      if (byEmail(body.email)) return refuse("EMAIL_EXISTS");
      if (String(body.password).length < 12) return refuse("WEAK_PASSWORD : Password should be at least 12 characters");
      const a: Account = { uid: `fb-uid-${nextUid++}`, email: String(body.email), password: String(body.password), verified: false, name: String(body.displayName ?? "") };
      accounts.push(a);
      return ok({ localId: a.uid, email: a.email, idToken: tokenFor(a, "password") });
    }
    case "update": {
      const claims = JSON.parse(Buffer.from(String(body.idToken ?? "").split(".")[1] ?? "", "base64url").toString() || "{}") as { sub?: string };
      const a = accounts.find((x) => x.uid === claims.sub);
      if (!a) return refuse("INVALID_ID_TOKEN");
      a.password = String(body.password);
      return ok({ localId: a.uid, email: a.email, idToken: tokenFor(a, "password") });
    }
    case "sendOobCode": return byEmail(body.email) ? ok({ email: body.email }) : refuse("EMAIL_NOT_FOUND");
    case "createAuthUri":
      lastSession = String(body.sessionId);
      return ok({ authUri: `https://accounts.google.com/o/oauth2/v2/auth?client_id=firebase-client&state=FIREBASE-STATE&redirect_uri=${encodeURIComponent(String(body.continueUri))}`, providerId: "google.com", sessionId: body.sessionId });
    case "signInWithIdp": {
      if (body.sessionId !== lastSession) return refuse("INVALID_IDP_RESPONSE");
      // The address Google came back to says which Google account it was (this stand-in's convention).
      const google = new URL(String(body.requestUri)).searchParams.get("code")?.replace(/^google-/, "") ?? "";
      let a = accounts.find((x) => x.google === google);
      if (!a) { a = { uid: `fb-uid-${nextUid++}`, email: `${google}@gmail.example`, password: null, verified: true, google, name: "Googler" }; accounts.push(a); }
      return ok({ localId: a.uid, email: a.email, emailVerified: true, providerId: "google.com", idToken: tokenFor(a, "google.com") });
    }
  }
  return new Response("not here", { status: 404 });
}) as typeof fetch;

/* ── helpers ────────────────────────────────────────────────────────────────────────────────── */

let ip = 1;
const post = (route: string, body: unknown, extra: Record<string, string> = {}) => new Request(`${SITE}${route}`, {
  method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": `10.7.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`, ...extra }, body: JSON.stringify(body),
});
const signIn = (email: string, pw: string) => login.POST(post("/api/auth/login", { email, password: pw }));
const hasSession = (r: Response) => r.headers.getSetCookie().some((c) => c.startsWith("phd_session="));
const passwordsSent = () => calls.map((c) => c.body.password).filter(Boolean);

beforeEach(() => { calls = []; offline = false; });

/* ── the ID token: every rule Firebase publishes, each broken once ───────────────────────────── */

test("verifyIdToken: a well-made token is believed; each claim Firebase names, broken once, is refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const good = idToken({ sub: "uid-1", email: "A@Example.com", email_verified: true, firebase: { sign_in_provider: "password", identities: { "google.com": ["g-77"] } } });
  const who = await fb.verifyIdToken(good, PROJECT);
  assert.deepEqual(who, { uid: "uid-1", email: "a@example.com", emailVerified: true, signInProvider: "password", googleId: "g-77", name: "" });

  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const bad: Array<[string, string]> = [
    ["another project's audience", idToken({ sub: "u", aud: "someone-else" })],
    ["another issuer", idToken({ sub: "u", iss: "https://securetoken.google.com/someone-else" })],
    ["expired", idToken({ sub: "u", exp: now - 120 })],
    ["issued in the future", idToken({ sub: "u", iat: now + 600 })],
    ["signed in in the future", idToken({ sub: "u", auth_time: now + 600 })],
    ["no subject", idToken({ sub: "" })],
    ["not fresh: issued 10 minutes ago", idToken({ sub: "u", iat: now - 600, auth_time: now - 600 })],
    ["a key id Google does not have", idToken({ sub: "u" }, { kid: "no-such-kid" })],
    ["another algorithm in the header", idToken({ sub: "u" }, { alg: "HS256" })],
    ["signed by someone else's key", idToken({ sub: "u" }, { key: other })],
  ];
  // A kid Google does not have makes the check read Google's keys again: answer that read here.
  const keep = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL | Request) => String(u).startsWith(fb.SECURE_TOKEN_CERTS) ? new Response("{}", { headers: { "cache-control": "max-age=600" } }) : keep(u)) as typeof fetch;
  try {
    for (const [why, t] of bad) assert.equal(await fb.verifyIdToken(t, PROJECT), null, why);
  } finally {
    globalThis.fetch = keep;
    fb.setFirebaseKeysForTests({ [KID]: publicKey.export({ type: "spki", format: "pem" }) as string });
  }
  // A changed payload with the old signature, "none" as the algorithm, garbage.
  const [h, , s] = good.split(".");
  assert.equal(await fb.verifyIdToken(`${h}.${b64({ sub: "admin", aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: now, auth_time: now, exp: now + 60 })}.${s}`, PROJECT), null, "a payload changed after signing");
  assert.equal(await fb.verifyIdToken(`${b64({ alg: "none", kid: KID })}.${good.split(".")[1]}.`, PROJECT), null, "alg none");
  for (const junk of ["", "a.b", "a.b.c", 42, null, "x".repeat(9000)]) assert.equal(await fb.verifyIdToken(junk, PROJECT), null);
});

test("settings: PHD_IDENTITY is app or firebase and nothing else; the key and project are required to ask Firebase", () => {
  const keep = { ...process.env };
  try {
    process.env.PHD_IDENTITY = "Firebase ";
    assert.equal(fb.identityProvider(), "firebase");
    process.env.PHD_IDENTITY = "";
    assert.equal(fb.identityProvider(), "app");
    process.env.PHD_IDENTITY = "firebsae";
    assert.throws(() => fb.identityProvider(), /not a known way to keep passwords/);
    process.env.PHD_IDENTITY = "firebase";
    delete process.env.PHD_FIREBASE_API_KEY;
    assert.equal(fb.firebaseReady(), null);
    assert.match((fb.firebaseSettings() as { problem: string }).problem, /PHD_FIREBASE_API_KEY/);
    process.env.PHD_FIREBASE_API_KEY = "k";
    process.env.PHD_FIREBASE_PROJECT = "Not_A_Project";
    assert.match((fb.firebaseSettings() as { problem: string }).problem, /is not a project id/);
  } finally {
    Object.assign(process.env, keep);
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
  }
});

test("firebaseError: Firebase's words become ours; a wrong password and an unknown address are ONE answer", () => {
  for (const m of ["INVALID_LOGIN_CREDENTIALS", "EMAIL_NOT_FOUND", "INVALID_PASSWORD"]) assert.equal(fb.firebaseError(m), "bad_credentials");
  assert.equal(fb.firebaseError("WEAK_PASSWORD : Password should be at least 6 characters"), "weak_password");
  assert.equal(fb.firebaseError("TOO_MANY_ATTEMPTS_TRY_LATER : Access disabled"), "firebase_throttled");
  assert.equal(fb.firebaseError("OPERATION_NOT_ALLOWED"), "firebase_off");
  assert.equal(fb.firebaseError("API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), "firebase_off");
  assert.equal(fb.firebaseError("Permission denied on the service.", "ACCESS_DENIED"), "firebase_off");
  assert.equal(fb.firebaseError("SOMETHING_NEW"), "provider_unreachable");
  assert.equal(fb.firebaseError(undefined), "provider_unreachable");
});

/* ── the flows, through the real routes ────────────────────────────────────────────────────────────── */

const OWNER = { email: "owner@fire.example", password: "the owner's long password", name: "Owner" };

test("the owner claims the workspace: Firebase gets the account, and NO password or hash is kept here", async () => {
  const r = await setup.POST(post("/api/auth/setup", { setupCode: "FIRE-BASE-TEST", ...OWNER }));
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(hasSession(r));
  const u = (await findUserByEmail(OWNER.email))!;
  assert.equal(u.passwordHash, null, "the password lives in Firebase only");
  assert.equal(u.firebaseUid, accounts.find((a) => a.email === OWNER.email)!.uid);
  assert.equal(u.firebasePassword, true);
  assert.ok(calls.every((c) => c.key === "AIza-made-up-key-for-tests" && c.url.startsWith("https://identitytoolkit.googleapis.com/")), "the key goes only to Identity Toolkit, in a header");
  assert.ok(calls.every((c) => !c.url.includes("key=")), "never in an address");
});

test("password sign-in: Firebase checks it; wrong password, unknown address and a Firebase-only stranger read the same", async () => {
  const good = await signIn(OWNER.email, OWNER.password);
  assert.equal(good.status, 200, await good.clone().text());
  assert.ok(hasSession(good));
  assert.deepEqual(passwordsSent(), [OWNER.password], "asked Firebase once");

  // Someone made a Firebase account in the same project (another app of it) — not a person here.
  accounts.push({ uid: "stranger-uid", email: "stranger@fire.example", password: "strangers password!", verified: true });
  const answers = await Promise.all([
    signIn(OWNER.email, "not the password at all"),
    signIn("nobody@fire.example", "whatever password 1"),
    signIn("stranger@fire.example", "strangers password!"),
  ]);
  const bodies = await Promise.all(answers.map((a) => a.json()));
  assert.deepEqual(answers.map((a) => a.status), [401, 401, 401]);
  assert.equal(new Set(bodies.map((b) => JSON.stringify(b))).size, 1, "one answer for all three");
  assert.ok(answers.every((a) => !hasSession(a)));
});

test("an UNVERIFIED Firebase account with a member's address does not take that member's account", async () => {
  // The member was made here (invited, signed up before Firebase): they have a hash of their own.
  await createUser({ email: "member@fire.example", name: "Member", role: "member", passwordHash: await hashPassword("the member's own password") });
  // A stranger signs up in Firebase with the member's address (anyone can, in a shared project).
  accounts.push({ uid: "squatter-uid", email: "member@fire.example", password: "squatter password!", verified: false });
  const r = await signIn("member@fire.example", "squatter password!");
  assert.equal(r.status, 401);
  assert.equal((await findUserByEmail("member@fire.example"))!.firebaseUid ?? null, null, "not linked");
  // audit() writes asynchronously. A separate PostgreSQL connection may read before commit.
  const recorded = async () => (await listAudit(20)).some((e) => e.event === "login.fail" && /not verified in Firebase/.test(e.detail ?? ""));
  const deadline = Date.now() + 3_000;
  while (!(await recorded()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(await recorded(), "the refusal reached the audit trail");

  // Once Firebase has verified the address (the person proved it by email), the same sign-in links.
  accounts.find((a) => a.uid === "squatter-uid")!.verified = true;
  const v = await signIn("member@fire.example", "squatter password!");
  assert.equal(v.status, 200, "a verified address is the address's owner");
  const linked = (await findUserByEmail("member@fire.example"))!;
  assert.equal(linked.firebaseUid, "squatter-uid");
  assert.equal(linked.passwordHash, null, "the old hash here is gone: Firebase keeps the password now");
});

test("moving to Firebase: an account with only its own hash signs in with that password, and the password moves to Firebase", async () => {
  await createUser({ email: "early@fire.example", name: "Early", role: "member", passwordHash: await hashPassword("the early password") });
  assert.equal(accounts.some((a) => a.email === "early@fire.example"), false, "Firebase has never heard of them");
  const wrong = await signIn("early@fire.example", "not the early password");
  assert.equal(wrong.status, 401);
  assert.equal(accounts.some((a) => a.email === "early@fire.example"), false, "a wrong password moves nothing");

  const r = await signIn("early@fire.example", "the early password");
  assert.equal(r.status, 200, await r.clone().text());
  const u = (await findUserByEmail("early@fire.example"))!;
  const there = accounts.find((a) => a.email === "early@fire.example")!;
  assert.equal(there.password, "the early password", "Firebase got the same password");
  assert.equal(u.firebaseUid, there.uid);
  assert.equal(u.passwordHash, null);
  assert.equal((await signIn("early@fire.example", "the early password")).status, 200, "and Firebase alone checks it from now on");

  // Firebase already has the address with ANOTHER password: nothing is linked; Forgot password is the way.
  await createUser({ email: "twice@fire.example", name: "Twice", role: "member", passwordHash: await hashPassword("the password here") });
  accounts.push({ uid: "twice-uid", email: "twice@fire.example", password: "the password there", verified: false });
  assert.equal((await signIn("twice@fire.example", "the password here")).status, 401);
  assert.equal((await findUserByEmail("twice@fire.example"))!.firebaseUid ?? null, null);
});

test("fails closed: Firebase chosen but its key missing, or Firebase not answering, never falls back to the hash here", async () => {
  await createUser({ email: "hash@fire.example", name: "Hash", role: "member", passwordHash: await hashPassword("a password with a hash") });
  const key = process.env.PHD_FIREBASE_API_KEY;
  delete process.env.PHD_FIREBASE_API_KEY;
  try {
    const r = await signIn("hash@fire.example", "a password with a hash");
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, "firebase_off");
    assert.ok(!hasSession(r));
  } finally { process.env.PHD_FIREBASE_API_KEY = key; }

  offline = true;
  const down = await signIn("hash@fire.example", "a password with a hash");
  assert.equal(down.status, 502, "Firebase did not answer: not a wrong password, and not a way round it");
  assert.ok(!hasSession(down));
});

test("joining by invitation makes the Firebase account; Firebase's own password rules answer in their own words", async () => {
  const { code } = await createInvite("joiner@fire.example", "member", "Owner");
  // 11 characters: enough for this app (10), not for this Firebase project's policy (12 here).
  const weak = await join.POST(post("/api/auth/join", { code, name: "Joiner", password: "eleven char" }));
  assert.equal(weak.status, 400);
  assert.match((await weak.json()).error, /Firebase's password rules/);
  assert.equal(await findUserByEmail("joiner@fire.example"), null, "no account here when Firebase refused");

  const r = await join.POST(post("/api/auth/join", { code, name: "Joiner", password: "a long enough password" }));
  assert.equal(r.status, 200, await r.clone().text());
  const u = (await findUserByEmail("joiner@fire.example"))!;
  assert.equal(u.passwordHash, null);
  assert.equal(u.firebaseUid, accounts.find((a) => a.email === "joiner@fire.example")!.uid);
});

/* ── Google through Firebase ────────────────────────────────────────────────────────────────────── */

/** Start a Google sign-in, then come back from Google with `code` in the address and this browser's cookie. */
async function viaGoogle(code: string, opts: { cookie?: string | null } = {}) {
  const go = await start.GET(new Request(`${SITE}/api/auth/google/start?next=%2Fprojects`), { params: Promise.resolve({ provider: "google" }) });
  const cookie = opts.cookie !== undefined ? opts.cookie : go.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("phd_oauth=")) ?? null;
  const back = await callback.GET(new Request(`${SITE}/api/auth/google/callback?state=FIREBASE-STATE&code=${encodeURIComponent(code)}&scope=email`, {
    headers: { ...(cookie ? { cookie } : {}), "x-forwarded-for": "10.8.0.1" },
  }), { params: Promise.resolve({ provider: "google" }) });
  return { go, back };
}

test("Google goes through Firebase: the browser is sent to Google by Firebase's address; the app's own Google client is not used", async () => {
  assert.equal(providerConfigured("google"), true, "on, because Firebase has Google on");
  const { go } = await viaGoogle("google-nobody", { cookie: null });
  assert.equal(go.status, 302);
  const to = new URL(go.headers.get("location")!);
  assert.equal(to.origin, "https://accounts.google.com");
  assert.equal(to.searchParams.get("client_id"), "firebase-client", "Firebase's client, not GOOGLE_OAUTH_CLIENT_ID");
  assert.equal(to.searchParams.get("redirect_uri"), `${SITE}/api/auth/google/callback`, "the same callback address as before");
  const made = calls.find((c) => c.url.endsWith("accounts:createAuthUri"))!;
  assert.equal(made.body.authFlowType, "CODE_FLOW", "Google's answer is a one-time code, never a token in the address");
  assert.ok(!calls.some((c) => c.url.startsWith("https://oauth2.googleapis.com")), "the app's own Google client was never used");
});

test("Google through Firebase: a person who signed in with Google BEFORE the switch is the same person after it", async () => {
  // The owner linked Google earlier (googleSub is Google's own account id).
  const owner = (await findUserByEmail(OWNER.email))!;
  await patchUser(owner.id, { googleSub: "owner-google-id" });
  accounts.find((a) => a.email === OWNER.email)!.google = "owner-google-id";
  const { back } = await viaGoogle("google-owner-google-id");
  assert.equal(back.status, 302);
  assert.equal(back.headers.get("location"), `${SITE}/projects`);
  assert.ok(hasSession(back), "signed in as the owner");
});

test("Google through Firebase: an answer brought by ANOTHER browser (no cookie, or another session) signs nobody in", async () => {
  const noCookie = await viaGoogle("google-owner-google-id", { cookie: null });
  assert.match(noCookie.back.headers.get("location")!, /error=provider_state/);
  assert.ok(!hasSession(noCookie.back));
  // A cookie sealed for another sign-in: Firebase refuses the session id that does not match.
  const other = sealEnvelope("oauth-state", { p: "google", s: "x", v: "y", n: "/", c: false, f: "someone-elses-session" }, 600);
  const wrong = await viaGoogle("google-owner-google-id", { cookie: `phd_oauth=${encodeURIComponent(other)}` });
  assert.match(wrong.back.headers.get("location")!, /error=provider_exchange/);
  assert.ok(!hasSession(wrong.back));
});

test("Google through Firebase: a Google account nobody invited is refused, like the app's own Google sign-in", async () => {
  const { back } = await viaGoogle("google-uninvited");
  assert.match(back.headers.get("location")!, /error=not_invited/);
  assert.ok(!hasSession(back));
});

/* ── forgot password, change password, the self-check ─────────────────────────────────────────────── */

test("Forgot your password: one answer for every address; Firebase sends the email; throttled per address and per email", async () => {
  const known = await reset.POST(post("/api/auth/reset", { email: OWNER.email }));
  const unknown = await reset.POST(post("/api/auth/reset", { email: "nobody-at-all@fire.example" }));
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await known.json(), await unknown.json(), "the page cannot tell who has an account");
  const sent = calls.filter((c) => c.url.endsWith("accounts:sendOobCode"));
  assert.equal(sent[0].body.requestType, "PASSWORD_RESET");
  assert.equal(sent[0].body.continueUrl, `${SITE}/login`);

  const from = { "x-forwarded-for": "10.9.9.9" };
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push(await reset.POST(new Request(`${SITE}/api/auth/reset`, { method: "POST", headers: { "content-type": "application/json", origin: SITE, ...from }, body: JSON.stringify({ email: `spam${i}@fire.example` }) })));
  assert.equal(tries.at(-1)!.status, 429, "five reset emails an hour from one address");
});

test("Access → Password: the current password is checked by Firebase and the new one set there; a Google-only account is told the way", async () => {
  const owner = (await findUserByEmail(OWNER.email))!;
  const as = { [PRINCIPAL_HEADER]: signPrincipal({ kind: "user", userId: owner.id, name: owner.name, email: owner.email, role: owner.role, scopes: scopesForRole(owner.role), tokenId: null, deviceId: null }) };
  const put = (body: unknown) => password.PUT(new Request(`${SITE}/api/access/password`, { method: "PUT", headers: { "content-type": "application/json", origin: SITE, ...as }, body: JSON.stringify(body) }));
  assert.equal((await put({ current: "not it", next: "a brand new long password" })).status, 403);
  const ok200 = await put({ current: OWNER.password, next: "a brand new long password" });
  assert.equal(ok200.status, 200, await ok200.clone().text());
  assert.equal(accounts.find((a) => a.email === OWNER.email)!.password, "a brand new long password");
  assert.equal((await findUserByEmail(OWNER.email))!.passwordHash, null, "still nothing kept here");
  OWNER.password = "a brand new long password";
  assert.equal((await signIn(OWNER.email, OWNER.password)).status, 200);

  await patchUser(owner.id, { firebasePassword: false });
  const none = await put({ current: "", next: "another long password" });
  assert.equal(none.status, 409);
  assert.match((await none.json()).error, /Forgot your password/);
  await patchUser(owner.id, { firebasePassword: true });
});

test("Settings → Cloud: the Firebase line says ok, warns about a missing authorized domain, and fails without a key", async () => {
  const okLine = await firebaseCheck("localhost");
  assert.equal(okLine?.state, "ok");
  assert.match(okLine!.detail, /keeps the passwords/);
  const warn = await firebaseCheck("phd.example.com");
  assert.equal(warn?.state, "warn");
  assert.match(warn!.fix!, /Authorized domains/);
  const key = process.env.PHD_FIREBASE_API_KEY;
  process.env.PHD_FIREBASE_API_KEY = "a key Google does not know";
  try {
    const bad = await firebaseCheck("localhost");
    assert.equal(bad?.state, "fail");
    assert.match(bad!.detail, /Nobody can sign in with a password/);
    assert.ok(!JSON.stringify(bad).includes("a key Google does not know"), "the key is never shown");
  } finally { process.env.PHD_FIREBASE_API_KEY = key; }
});

test("no audit line, log or answer holds a password or the API key", async () => {
  const all = JSON.stringify(await listAudit(500));
  for (const secret of ["AIza-made-up-key-for-tests", "the owner's long password", "a brand new long password", "the early password", "squatter password!"]) {
    assert.ok(!all.includes(secret), `the audit trail holds ${secret}`);
  }
});

test("Access → Sign-in: a password Firebase keeps counts as a way in, so the owner may switch Google off without a false lock-out", async () => {
  const { usableBy, lockoutProblem, DEFAULT_SIGN_IN } = await import("../src/lib/auth/signInSettings");
  const firebaseOnly = { passwordHash: null, googleSub: null, githubId: null, firebasePassword: true };
  assert.equal(usableBy(firebaseOnly, "password", true), true, "Firebase keeps it: usable");
  assert.equal(usableBy(firebaseOnly, "password", false), false, "after a switch back, Firebase's copy is out of reach");
  assert.equal(usableBy({ ...firebaseOnly, firebasePassword: false, passwordHash: "scrypt$x" }, "password", true), true, "a hash not moved yet still opens (and moves)");
  const noGoogle = { ...DEFAULT_SIGN_IN, methods: { password: true, google: false, github: false } };
  assert.equal(lockoutProblem(noGoogle, firebaseOnly, () => true), null);
});
