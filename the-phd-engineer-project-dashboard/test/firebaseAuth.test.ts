import "./quarterHour";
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

/** `reason`: how Google's own gate in front of Firebase refuses a key, as asked of the real one with a made-up key (29 Dec 2026). */
const refuse = (message: string, status = 400, reason?: string) => new Response(JSON.stringify({ error: { code: status, message, errors: [{ message, domain: "global", reason: "invalid" }],
  ...(reason && { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com", metadata: { service: "identitytoolkit.googleapis.com" } }] }) } }), { status, headers: { "content-type": "application/json" } });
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
  if (headers.get("x-goog-api-key") === "a key for one website only") return refuse("Requests from referer <empty> are blocked.", 403, "API_KEY_HTTP_REFERRER_BLOCKED");
  if (headers.get("x-goog-api-key") !== "AIza-made-up-key-for-tests") return refuse("API key not valid. Please pass a valid API key.", 400, "API_KEY_INVALID");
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
  // A limit on the key is a fault of the key, not of the network (#card1918). The names are Google's (google/api/error_reason.proto).
  for (const limit of ["SERVICE", "HTTP_REFERRER", "IP_ADDRESS", "ANDROID_APP", "IOS_APP"]) {
    assert.equal(fb.firebaseError("Requests from referer <empty> are blocked.", `API_KEY_${limit}_BLOCKED`), "firebase_off", limit);
  }
  assert.equal(fb.firebaseError("Quota exceeded for quota metric 'Queries'.", "RATE_LIMIT_EXCEEDED"), "firebase_throttled");
  assert.equal(fb.firebaseError("Something else is off.", "SERVICE_NOT_VISIBLE"), "provider_unreachable");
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
  assert.equal((await join.POST(post("/api/auth/join", { code, name: "Claude", password: "a long enough password" }))).status, 400);
  assert.ok(!accounts.some((a) => a.email === "joiner@fire.example"), "nor in Firebase when the name is refused (#card1719)");

  const r = await join.POST(post("/api/auth/join", { code, name: "Joiner", password: "a long enough password" }));
  assert.equal(r.status, 200, await r.clone().text());
  const u = (await findUserByEmail("joiner@fire.example"))!;
  assert.equal(u.passwordHash, null);
  assert.equal(u.firebaseUid, accounts.find((a) => a.email === "joiner@fire.example")!.uid);
});

/* ── Google through Firebase ────────────────────────────────────────────────────────────────────── */

/** Start a Google sign-in, then come back from Google with `code` in the address and this browser's cookie. */
async function viaGoogle(code: string, opts: { cookie?: string | null; next?: string } = {}) {
  const go = await start.GET(new Request(`${SITE}/api/auth/google/start?next=${encodeURIComponent(opts.next ?? "/projects")}`), { params: Promise.resolve({ provider: "google" }) });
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

test("Guest Portal uses Firebase Google verification without enrolling the reader", async () => {
  const next = "/shared?id=" + "a".repeat(32);
  const { back } = await viaGoogle("google-visitor", { next });
  assert.equal(back.headers.get("location"), SITE + next);
  assert.ok(!hasSession(back));
  const cookie = back.headers.getSetCookie().find(c => c.startsWith("phd_viewer="));
  assert.ok(cookie?.includes("Path=/api/shared"));
  assert.equal(await findUserByEmail("visitor@gmail.example"), null);
  const visitor = await import("../src/app/api/shared/route");
  const res = await visitor.GET(new Request(SITE + "/api/shared", {headers: {cookie:cookie!.split(";")[0]}}));
  assert.deepEqual(await res.json(), {email:"visitor@gmail.example",items:[]});
  const noProof = await viaGoogle("google-visitor", { next, cookie:null });
  assert.ok(!noProof.back.headers.getSetCookie().some(c => c.startsWith("phd_viewer=")));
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
  try {
    for (const wrong of ["a key Google does not know", "a key for one website only"]) {
      process.env.PHD_FIREBASE_API_KEY = wrong;
      const bad = await firebaseCheck("localhost");
      assert.equal(bad?.state, "fail", wrong);
      assert.match(bad!.detail, /Nobody can sign in with a password/);
      // The way out is the key, never the network. Such a limit is easily made: GitHub sign-in asks for a key that has one (deploy/README.md).
      assert.match(bad!.fix!, /^Check the Web API key .*not limited to certain websites or IP addresses .*Application restrictions: None/, wrong);
      assert.ok(!JSON.stringify(bad).includes(wrong), "the key is never shown");
    }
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

test("Firebase GitHub login verifies both identities and access rules, with no vault entry", async () => {
  const route = await import("../src/app/api/auth/github/firebase/route");
  const { firebaseGithubClient, callbackUrl } = await import("../src/lib/auth/providers");
  const { changeSignInSettings, DEFAULT_SIGN_IN } = await import("../src/lib/auth/signInSettings");
  const saveSignInSettings = (next: typeof DEFAULT_SIGN_IN, by: string) => changeSignInSettings(by, () => next);
  const { credentialsWithOrigin } = await import("../src/lib/forgeAuth");
  const path = "/api/auth/github/firebase";
  const previous = globalThis.fetch;
  const token = "gho_test_no_store";
  let verified = false, email = OWNER.email, calls = 0;
  const bound = (provider = "github.com", id = "142") => idToken({
    sub: "uid-142", email: OWNER.email, email_verified: true,
    firebase: { sign_in_provider: provider, identities: { "github.com": [id] } },
  });
  const enter = (id = bound(), extra = {}) => route.POST(post(path, { idToken: id, accessToken: token }, extra));
  try {
    process.env.PHD_FIREBASE_GITHUB_WEB_KEY = process.env.PHD_FIREBASE_API_KEY;
    assert.equal(firebaseGithubClient(), null);
    assert.equal((await enter()).status, 409);
    process.env.PHD_FIREBASE_GITHUB_WEB_KEY = "test-browser-key";
    assert.equal(providerConfigured("github"), true);
    assert.equal(callbackUrl(SITE, "github"), "https://phd-test-project.firebaseapp.com/__/auth/handler");
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
      if (String(url) === "https://api.github.com/user") return ok({ id: 142, login: "octo" });
      if (String(url) === "https://api.github.com/user/emails") return ok([{ primary: true, verified, email }]);
      throw Error("unexpected URL");
    };
    assert.equal((await enter(bound(), { origin: "https://elsewhere.example" })).status, 403);
    assert.equal((await enter(bound("password"))).status, 401);
    assert.equal((await enter("invalid")).status, 401);
    await saveSignInSettings({ ...DEFAULT_SIGN_IN, methods: { ...DEFAULT_SIGN_IN.methods, github: false } }, "test");
    assert.equal((await enter()).status, 403);
    assert.equal(calls, 0);
    await saveSignInSettings(DEFAULT_SIGN_IN, "test");
    assert.equal((await enter(bound("github.com", "27"))).status, 401);
    assert.equal((await enter()).status, 403, "no unverified email linking");
    verified = true;
    email = "unknown@elsewhere.example";
    assert.equal((await enter()).status, 403, "no workspace invitation");
    email = OWNER.email;
    const response = await enter();
    assert.equal(response.status, 200);
    assert.ok(hasSession(response));
    assert.equal((await findUserByEmail(OWNER.email))?.githubId, "142");
    assert.equal((await credentialsWithOrigin()).length, 0);
    assert.ok(!(await response.text()).includes(token));
    assert.ok(!JSON.stringify(await listAudit(100)).includes(token));
  } finally {
    globalThis.fetch = previous;
    delete process.env.PHD_FIREBASE_GITHUB_WEB_KEY;
    await saveSignInSettings(DEFAULT_SIGN_IN, "test");
  }
});

test("Connect GitHub requires an admin, the exact repository and repository scopes", async () => {
  const route = await import("../src/app/api/settings/forge/github/route");
  const { credentialsWithOrigin } = await import("../src/lib/forgeAuth");
  const owner = (await findUserByEmail(OWNER.email))!;
  const as = { [PRINCIPAL_HEADER]: signPrincipal({ kind: "user", userId: owner.id, name: owner.name, email: owner.email, role: owner.role, scopes: scopesForRole(owner.role), tokenId: null, deviceId: null }) };
  const previous = globalThis.fetch;
  let scope = "user:email", hidden = false, called = 0;
  const accessToken = "gho_account_private_mock";
  const connect = (repo = "git@github.com:dev/site.git", headers: Record<string,string> = as) =>
    route.POST(post("/api/settings/forge/github", { repo, accessToken }, headers));
  try {
    process.env.PHD_FIREBASE_GITHUB_WEB_KEY = "test-browser-key";
    globalThis.fetch = async (url, init) => {
      called++;
      if (String(url) === "https://api.github.com/user") return ok({ id: 71, login: "octo" });
      assert.equal(String(url), "https://api.github.com/repos/dev/site");
      assert.equal(init?.redirect, "manual");
      return Response.json({ full_name: "Dev/Site", private: hidden }, { headers: { "x-oauth-scopes": scope } });
    };
    assert.equal((await connect(undefined, {})).status, 401);
    assert.equal((await connect(undefined, { ...as, origin: "https://outside.example" })).status, 403);
    assert.equal((await connect("https://github.com.evil.example/dev/site")).status, 400);
    assert.equal(called, 0);
    assert.equal((await connect()).status, 403);
    scope = "public_repo"; hidden = true;
    assert.equal((await connect()).status, 403);
    assert.equal((await credentialsWithOrigin()).length, 0);
    scope = "user:email, repo";
    const success = await connect();
    assert.equal(success.status, 201);
    const saved = await success.json();
    assert.equal(saved.username, "octo");
    assert.ok(!JSON.stringify(saved).includes(accessToken));
    const [row] = await credentialsWithOrigin();
    assert.equal(row.id, saved.id);
    assert.equal(row.apiOrigin, "https://api.github.com");
    assert.equal(row.tokenType, "oauth");
    assert.ok(!JSON.stringify(row).includes(accessToken));
    scope = "public_repo"; hidden = false;
    assert.equal((await connect()).status, 409, "connecting the same account must not create duplicate rows");
    assert.equal((await credentialsWithOrigin()).length, 1);
  } finally {
    globalThis.fetch = previous;
    delete process.env.PHD_FIREBASE_GITHUB_WEB_KEY;
  }
});

test("renew GitHub credentials in place across methods and reject unverified changes without losing assignments", async () => {
  const settings = await import("../src/app/api/settings/forge/route");
  const oauth = await import("../src/app/api/settings/forge/github/route");
  const account = await import("../src/app/api/settings/forge/[id]/route");
  const { getStore } = await import("../src/lib/store");
  const { sealForgeToken, tokenForProject } = await import("../src/lib/forgeAuth");
  const { PUBLIC_API_ORIGIN } = await import("../src/lib/forge");
  const api = PUBLIC_API_ORIGIN.github;
  const store = await getStore();
  const owner = (await findUserByEmail(OWNER.email))!;
  const as = { [PRINCIPAL_HEADER]: signPrincipal({ kind: "user", userId: owner.id, name: owner.name, email: owner.email, role: owner.role, scopes: scopesForRole(owner.role), tokenId: null, deviceId: null }) };
  const previous = globalThis.fetch;
  const expired = "expired_mock_never_use";
  const old = await store.createForgeCredential({ host: "github", username: "AdminOne", label: "Work", tokenType: "classic",
    tokenEnc: sealForgeToken(expired, api), tokenTail: "old" });
  const path = "/api/settings/forge/" + old.id;
  const projects = await Promise.all(["alpha", "beta"].map(slug => store.createProject({
    name: slug, slug, repoUrl: "https://github.com/team/" + slug, forgeCredentialId: old.id,
  })));
  const patch = (body: object, headers: Record<string,string> = as) =>
    account.PATCH(new Request(post(path,body,headers), { method: "PATCH" }), { params: Promise.resolve({id:old.id}) });
  const fine = { token: "github_pat_replacement_test", tokenType: "fine-grained" };
  const classic = { token: "ghp_replacement_test", tokenType: "classic" };
  const grant = { token: "gho_renewed_test", tokenType: "oauth" };
  const read = async () => (await tokenForProject(old.id,"github",api)).auth?.token;
  let username="adminone", userId=49, access=false, valid=true, scope="user:email";
  const calls: string[] = [];
  try {
    process.env.PHD_FIREBASE_GITHUB_WEB_KEY = "test-browser-key";
    globalThis.fetch = async (url, init) => {
      assert.equal(init?.redirect,"manual");
      assert.equal(new URL(String(url)).origin,api);
      const auth = new Headers(init?.headers).get("authorization")!;
      calls.push(auth);
      if (String(url) === api+"/user") return Response.json({id:userId,login:username},
        {status:valid?200:401,headers:{"x-oauth-scopes":scope}});
      if (String(url).includes("/pulls?")) return Response.json([], {status: access || !String(url).includes("/beta/") ? 200 : 404});
      return Response.json({full_name:String(url).split("/repos/")[1],private:true},{headers:{"x-oauth-scopes":scope}});
    };
    assert.equal((await patch(fine,{})).status,401);
    assert.equal((await patch(fine,{...as,origin:"https://evil.invalid"})).status,403);
    assert.equal((await patch({...fine,host:"gitlab"})).status,400);
    assert.equal(calls.length,0);
    valid=false;
    assert.equal((await patch(fine)).status,400);
    valid=true; username="other-user";
    assert.equal((await patch(fine)).status,409);
    username="adminone";
    assert.equal((await patch(fine)).status,403, "missing access to the second project");
    access=true;
    assert.equal((await patch({...fine,action:"test"})).status,200);
    assert.equal(await read(),expired);
    for (const change of [fine,classic]) {
      const response=await patch(change);
      assert.equal(response.status,200);
      const result=await response.json();
      assert.equal(result.id,old.id);
      assert.equal(result.createdAt,old.createdAt);
      assert.equal(result.tokenType,change.tokenType);
      assert.equal(result.label,"Work");
      assert.ok(!JSON.stringify(result).includes(change.token) && !("tokenEnc" in result));
      assert.equal(await read(),change.token);
    }
    userId=99;
    assert.equal((await patch(fine)).status,409, "a reused login with a different GitHub ID");
    userId=49; username="renamed";
    assert.equal((await patch(grant)).status,403);
    scope="repo";
    assert.equal((await patch(grant)).status,200);
    assert.equal(await read(),grant.token);
    assert.ok(!calls.some(x=>x.includes(expired)));
    for(const project of projects) assert.equal((await store.getProject(project.id))?.forgeCredentialId,old.id);
    assert.equal((await settings.POST(post("/api/settings/forge",{host:"github",...fine},as))).status,409);
    const add = () => oauth.POST(post("/api/settings/forge/github",{source:"settings",accessToken:"gho_new_mock"},as));
    assert.equal((await add()).status,409);
    username="another"; userId=52;
    assert.equal((await add()).status,201);
    assert.equal(await read(),grant.token);
  } finally {
    globalThis.fetch = previous;
    delete process.env.PHD_FIREBASE_GITHUB_WEB_KEY;
  }
});

test("GitHub deadlines use absolute times and warn only during the last week", async () => {
  const { githubExpiry } = await import("../src/lib/forge");
  const { DAY, deadline } = await import("../src/lib/githubStatus");
  assert.equal(githubExpiry("2027-03-01 05:45:00 UTC"), "2027-03-01T05:45:00.000Z");
  assert.equal(githubExpiry("2027-03-01T11:15:00+05:30"), "2027-03-01T05:45:00.000Z");
  for (const v of [null, "", "not a date", "0"]) assert.equal(githubExpiry(v), undefined);
  const now = Date.now();
  const status = { id: "test", state: "active" as const, checkedAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * DAY).toISOString() };
  assert.equal(deadline(status, now - 1).due, false);
  assert.equal(deadline(status, now).due, true);
  assert.equal(deadline(status, now + 7 * DAY).state, "expired");
  assert.equal(deadline({ ...status, state: "unknown" }, now).due, true);
  assert.equal(deadline({ ...status, state: "invalid" }, now).due, false);
  assert.equal(deadline({ ...status, expiresAt: null }, now).due, false);
});

test("GitHub checks protect dates, keep the last deadline on errors and clear it on rotation", async () => {
  const health = await import("../src/app/api/settings/forge/status/route");
  const reminders = await import("../src/app/api/agent/github-reminders/route");
  const account = await import("../src/app/api/settings/forge/[id]/route");
  const { getStore, getDocStore } = await import("../src/lib/store");
  const { DEVICES, DEVICE_PAUSES } = await import("../src/lib/store/collections");
  const { sealForgeToken } = await import("../src/lib/forgeAuth");
  const { PUBLIC_API_ORIGIN } = await import("../src/lib/forge");
  const { rememberVerified } = await import("../src/lib/githubHealth");
  const store = await getStore(), docs = await getDocStore();
  const owner = (await findUserByEmail(OWNER.email))!;
  const principal = { kind: "user" as const, userId: owner.id, name: owner.name, email: owner.email, role: owner.role,
    scopes: scopesForRole(owner.role), tokenId: null, deviceId: null };
  const headers = { [PRINCIPAL_HEADER]: signPrincipal(principal) };
  const device = { ...principal, kind: "token" as const, tokenId: "paired", deviceId: "owner-device" };
  const request = (actor = device) => new Request(SITE, {headers:{ [PRINCIPAL_HEADER]: signPrincipal(actor) }});
  const path = "/api/settings/forge/status";
  const api = PUBLIC_API_ORIGIN.github;
  const tokenEnc = sealForgeToken("ghp_test_deadline", api, "66");
  const { id } = await store.createForgeCredential({ host:"github", username:"test_deadline", tokenType:"classic", tokenEnc,
    tokenTail:"line",label:"Test deadline" });
  const refresh = async () => {
    const response = await health.POST(post(path, { id }, headers));
    assert.equal(response.status, 200);
    const status = (await response.json()).statuses[0];
    assert.deepEqual(Object.keys(status).sort(), ["checkedAt","expiresAt","id","state"]);
    assert.equal(status.id, id);
    return status;
  };
  const date = new Date(Date.now() + 2 * 86400000).toISOString();
  const previous = globalThis.fetch;
  let code = 200, reportDate = true, n = 0;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), api + "/user");
      assert.equal(init?.redirect, "manual");
      if (new Headers(init?.headers).get("authorization")?.includes("test_deadline")) n++;
      if (!code) throw Error("offline");
      return Response.json({ login:"test_deadline", id:66 }, {status:code, headers:reportDate ? {"GitHub-Authentication-Token-Expiration":date} : {}});
    };
    assert.equal((await health.GET(request())).status,403);
    assert.equal((await health.POST(post(path,{id},{...headers,origin:"https://foreign.example"}))).status,403);
    assert.equal((await health.POST(post(path,{id:"../bad"},headers))).status,400);
    const first = await refresh();
    assert.equal(first.state,"active");
    assert.equal(first.expiresAt,date);
    const cached = await health.GET(new Request(SITE+path,{headers}));
    assert.equal(cached.headers.get("Cache-Control"),"private, no-store");
    assert.equal(n,1);
    await docs.set(DEVICES, device.deviceId, { userId:owner.id, tokenId:device.tokenId });
    assert.equal((await reminders.GET(new Request(SITE,{headers}))).status,403);
    assert.equal((await reminders.GET(request({...device, tokenId:"other"}))).status,403);
    assert.equal((await reminders.GET(request({...device, role:"member"}))).status,403);
    const due = await (await reminders.GET(request())).json();
    assert.deepEqual(Object.keys(due),["upcoming"]);
    assert.ok(due.upcoming.includes(date));
    await docs.set(DEVICE_PAUSES, device.deviceId, { at:"today" });
    assert.equal((await reminders.GET(request())).status,403);
    reportDate = false;
    for (code of [0, 403, 429, 503, 401]) {
      const status = await refresh();
      assert.equal(status.expiresAt,date);
      assert.equal(status.state,code === 401 ? "invalid" : "unknown");
    }
    await rememberVerified(id, tokenEnc, new Date(Date.now() - 1000).toISOString());
    assert.equal((await refresh()).state, "expired");
    code = 200;
    const replaced = await account.PATCH(post(path,{tokenType:"fine-grained",token:"github_pat_rotated_test"},headers),{params:Promise.resolve({id})});
    assert.equal(replaced.status,200);
    const all = await (await health.GET(new Request(SITE+path,{headers}))).json();
    const fresh = all.statuses.find((s: {id:string})=>s.id===id);
    assert.equal(fresh.state, "active");
    assert.equal(fresh.expiresAt, null);
    assert.ok(!JSON.stringify(all).includes("rotated_test"));
    await rememberVerified(id, tokenEnc, date);
    const rechecked = await (await health.GET(new Request(SITE+path,{headers}))).json();
    assert.equal(rechecked.statuses.find((s:{id:string})=>s.id===id).expiresAt,null);
  } finally {
    globalThis.fetch = previous;
    await docs.delete(DEVICE_PAUSES,device.deviceId);
    await docs.delete(DEVICES,device.deviceId);
    await store.deleteForgeCredential(id);
  }
});
