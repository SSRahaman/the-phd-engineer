import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  Sign-in, tokens and the OAuth server — exercised through the same functions the routes call,
  on the in-memory document store.

  >>> WHY these and not only route tests: each one pins a promise the Access page makes to its
  owner — "a revoked key stops working", "a second person cannot claim my workspace", "a stolen
  refresh token ends the grant", "a token can never do more than its user". None of them shows up
  in the UI when it breaks; they show up as an incident.
*/

/*
  The same scenarios run on Firestore when its emulator is up — the atomic "create only if
  absent" and `increment` that the single-use rules lean on are the adapter's, so they are worth
  proving there too. A fresh collection prefix per run keeps runs from seeing each other.
*/
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `auth${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_SECRET = "test-secret-for-auth";
process.env.PHD_AUTH = "required";
process.env.PHD_SETUP_CODE = "let-me-in";
process.env.PHD_ALLOWED_EMAILS = "@allowed.example, friend@else.example";

const { hashPassword, verifyPassword, newUserCode, normalizeUserCode, pkceChallenge, randomHex } = await import("../src/lib/auth/crypto");
const { claimWithPassword, signInWithPassword, signInWithProvider, joinWithInvite, SIGN_IN_MESSAGE } = await import("../src/lib/auth/signIn");
const { startSession, endAllSessions, listSessions, SESSION_COOKIE } = await import("../src/lib/auth/sessions");
const { authenticateRequest, principalForToken } = await import("../src/lib/auth/authenticate");
const { mintToken, findTokenByTid, revokeToken, listTokens } = await import("../src/lib/auth/tokens");
const { createInvite } = await import("../src/lib/auth/invites");
const { patchUser, getUser, isClaimed } = await import("../src/lib/auth/users");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const oauth = await import("../src/lib/auth/oauthServer");
const { attempts, countAttempt } = await import("../src/lib/auth/audit");
const { safeNext, sealEnvelope, openEnvelope, clientIp } = await import("../src/lib/auth/http");

const { resetStores } = await import("../src/lib/store");
after(() => resetStores()); // closes the Firestore client so the test process can exit

const req = (headers: Record<string, string> = {}) => new Request("https://phd.example.com/x", { headers });
const cookieOf = (setCookie: string) => setCookie.split(";")[0];

test("passwords: a hash verifies only its own password, and never the empty account", async () => {
  const h = await hashPassword("correct horse battery");
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword("correct horse battery", h), true);
  assert.equal(await verifyPassword("correct horse batterz", h), false);
  assert.equal(await verifyPassword("anything", null), false, "no stored hash never verifies");
  assert.equal(await verifyPassword("x".repeat(5000), h), false, "an oversized password is refused before hashing");
  assert.notEqual(h, await hashPassword("correct horse battery"), "every hash has its own salt");
});

test("user codes: readable alphabet, forgiving input", () => {
  const c = newUserCode();
  assert.match(c, /^[BCDFGHJKMNPQRSTVWXZ2]{4}-[BCDFGHJKMNPQRSTVWXZ2]{4}$/);
  assert.equal(normalizeUserCode(c.toLowerCase().replace("-", " ")), c);
  assert.equal(normalizeUserCode("AEIO-UAEI"), null, "vowels are not in the alphabet");
  assert.equal(normalizeUserCode("short"), null);
});

test("http helpers: next stays on this site, envelopes are purpose-bound, the address is the last hop", () => {
  assert.equal(safeNext("/projects/p1?tab=git"), "/projects/p1?tab=git");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", null, 7]) assert.equal(safeNext(bad), "/");
  const sealed = sealEnvelope("oauth-state", { s: "abc" }, 60);
  assert.equal(openEnvelope<{ s: string }>("oauth-state", sealed)?.s, "abc");
  assert.equal(openEnvelope("principal", sealed), null, "an envelope for one purpose is not valid for another");
  assert.equal(openEnvelope("oauth-state", sealed.slice(0, -2) + "xx"), null);
  assert.equal(openEnvelope("oauth-state", sealEnvelope("oauth-state", {}, -1)), null, "expired");
  assert.equal(clientIp(req({ "x-forwarded-for": "6.6.6.6, 10.0.0.1, 203.0.113.9" })), "203.0.113.9", "client-supplied entries come first; the trusted hop appends");
});

let ownerId = "";

test("claim: needs the setup code, works once, and the loser of a race gets nothing", async () => {
  assert.equal(await isClaimed(), false);
  const bad = await claimWithPassword(req(), { setupCode: "nope", name: "Mallory", email: "m@evil.example", password: "long enough pw" });
  assert.deepEqual(bad, { ok: false, error: "setup_code" });
  const weak = await claimWithPassword(req(), { setupCode: "let-me-in", name: "A", email: "a@example.com", password: "short" });
  assert.deepEqual(weak, { ok: false, error: "weak_password" });
  const long = await claimWithPassword(req(), { setupCode: "let-me-in", name: "A", email: "a@example.com", password: "p".repeat(300) });
  assert.deepEqual([long, SIGN_IN_MESSAGE.weak_password], [weak, "Use a password of 10 to 256 characters."], "one sentence that is right for both (#card1796)");

  const [a, b] = await Promise.all([
    claimWithPassword(req(), { setupCode: "let-me-in", name: "Ada", email: "Ada@Example.com", password: "ada's long password" }),
    claimWithPassword(req(), { setupCode: "let-me-in", name: "Bob", email: "bob@example.com", password: "bob's long password" }),
  ]);
  const winners = [a, b].filter((r) => r.ok);
  assert.equal(winners.length, 1, "exactly one claim wins");
  const w = winners[0];
  assert.ok(w.ok);
  assert.equal(w.user.role, "owner");
  ownerId = w.user.id;
  assert.equal(await isClaimed(), true);
  const late = await claimWithPassword(req(), { setupCode: "let-me-in", name: "Eve", email: "eve@example.com", password: "eve's long password" });
  assert.deepEqual(late, { ok: false, error: "already_claimed" });
});

test("password sign-in: one answer for 'no such user' and 'wrong password'; disabled is refused", async () => {
  const owner = (await getUser(ownerId))!;
  const pw = owner.email.startsWith("ada") ? "ada's long password" : "bob's long password";
  const ok = await signInWithPassword(req(), { email: owner.email.toUpperCase(), password: pw });
  assert.ok(ok.ok);
  assert.deepEqual(await signInWithPassword(req(), { email: owner.email, password: "wrong password!" }), { ok: false, error: "bad_credentials" });
  assert.deepEqual(await signInWithPassword(req(), { email: "nobody@example.com", password: pw }), { ok: false, error: "bad_credentials" });
});

test("sessions: the cookie authenticates, the bearer header wins over it, sign-out-everywhere works", async () => {
  const s1 = await startSession(ownerId, req({ "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Chrome/130" }));
  assert.match(s1.setCookie, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  const cookie = cookieOf(s1.setCookie);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`));

  const a = await authenticateRequest(req({ cookie }));
  assert.equal(a?.via, "cookie");
  assert.equal(a?.principal.kind, "user");
  assert.deepEqual(a?.principal.scopes, ["read", "write", "admin"]);

  assert.equal(await authenticateRequest(req({ cookie, authorization: "Bearer phd_" + "0".repeat(48) })), null, "a bad token is not rescued by a good cookie");
  assert.equal(await authenticateRequest(req({ cookie: `${SESSION_COOKIE}=not-a-session-value-at-all-000` })), null);

  await startSession(ownerId, req());
  assert.equal((await listSessions(ownerId)).length, 2);
  assert.equal(await endAllSessions(ownerId), 2);
  assert.equal(await authenticateRequest(req({ cookie })), null, "ended on this instance = gone at once");
});

test("tokens: scopes are capped by the user, revocation is immediate here, the raw value is never stored", async () => {
  const member = await signInWithProvider(req(), { provider: "google", subject: "g-1", email: "dev@allowed.example", name: "Dev" }, { claim: false });
  assert.ok(member.ok && member.created && member.user.role === "member", "the allow-list admits a member");

  const { raw, token } = await mintToken({ kind: "api", name: "CI", userId: member.user.id, scopes: ["admin"] });
  assert.match(raw, /^phd_[0-9a-f]{48}$/);
  assert.ok(!JSON.stringify(token).includes(raw), "the stored row does not contain the secret");
  const p = await principalForToken(raw);
  assert.deepEqual(p?.scopes, ["read", "write"], "a member's admin token is still a member");
  assert.equal(p?.kind, "token");
  assert.equal((await authenticateRequest(req({ authorization: `Bearer ${raw}` })))?.via, "bearer");
  assert.equal((await listTokens({ userId: member.user.id })).length, 1);

  await revokeToken((await findTokenByTid(token.tid))!);
  assert.equal(await principalForToken(raw), null);
  assert.equal((await listTokens({ userId: member.user.id })).length, 0);

  const second = await mintToken({ kind: "api", name: "CI 2", userId: member.user.id, scopes: ["write"] });
  assert.ok(await principalForToken(second.raw));
  await patchUser(member.user.id, { disabled: true });
  evictAllCredentials();
  assert.equal(await principalForToken(second.raw), null, "a disabled person's tokens stop working");
  assert.deepEqual(await signInWithProvider(req(), { provider: "google", subject: "g-1", email: "dev@allowed.example", name: "Dev" }, { claim: false }), { ok: false, error: "disabled" });
});

test("provider sign-in: unverified email and strangers are refused; an invitation admits with its role", async () => {
  assert.deepEqual(await signInWithProvider(req(), { provider: "github", subject: "gh-9", email: null, name: "X" }, { claim: false }), { ok: false, error: "email_unverified" });
  assert.deepEqual(await signInWithProvider(req(), { provider: "github", subject: "gh-9", email: "stranger@nowhere.example", name: "X" }, { claim: false }), { ok: false, error: "not_invited" });
  assert.deepEqual(await signInWithProvider(req(), { provider: "github", subject: "gh-9", email: "stranger@nowhere.example", name: "X" }, { claim: true }), { ok: false, error: "not_invited" }, "the claim flag means nothing once the workspace is claimed");

  await createInvite("pat@team.example", "owner", "Ada");
  const viaProvider = await signInWithProvider(req(), { provider: "github", subject: "gh-10", email: "pat@team.example", name: "Pat" }, { claim: false });
  assert.ok(viaProvider.ok && viaProvider.user.role === "owner");
  const again = await signInWithProvider(req(), { provider: "github", subject: "gh-10", email: "changed@team.example", name: "Pat" }, { claim: false });
  assert.ok(again.ok && again.user.id === viaProvider.user.id, "matched by the provider's id, not by whatever email it reports later");

  const { code } = await createInvite("sam@team.example", "member", "Ada");
  assert.deepEqual(await joinWithInvite(req(), { code: "0".repeat(48), name: "Sam", password: "sam's long password" }), { ok: false, error: "invite_invalid" });
  const joined = await joinWithInvite(req(), { code, name: "Sam", password: "sam's long password" });
  assert.ok(joined.ok && joined.user.role === "member" && joined.user.email === "sam@team.example");
  assert.deepEqual(await joinWithInvite(req(), { code, name: "Sam", password: "sam's long password" }), { ok: false, error: "invite_invalid" }, "an invitation works once");
});

test("throttle counters add up within a window", async () => {
  assert.equal(await attempts("k1", 900), 0);
  assert.equal(await countAttempt("k1", 900), 1);
  assert.equal(await countAttempt("k1", 900), 2);
  assert.equal(await attempts("k1", 900), 2);
  assert.equal(await attempts("k2", 900), 0);
});

test("oauth: redirect URIs — https anywhere, http only to loopback, loopback port is free", () => {
  assert.equal(oauth.redirectUriProblem("https://claude.ai/api/mcp/auth_callback"), null);
  assert.equal(oauth.redirectUriProblem("http://127.0.0.1:53211/callback"), null);
  assert.equal(oauth.redirectUriProblem("http://localhost/cb"), null);
  assert.ok(oauth.redirectUriProblem("http://example.com/cb"));
  assert.ok(oauth.redirectUriProblem("https://example.com/cb#frag"));
  assert.ok(oauth.redirectUriProblem("https://user:pw@example.com/cb"));
  assert.ok(oauth.redirectUriProblem("javascript:alert(1)"));
  const c = { redirectUris: ["http://localhost:1234/callback", "https://app.example/cb"] };
  assert.equal(oauth.redirectAllowed(c, "http://localhost:9999/callback"), true);
  assert.equal(oauth.redirectAllowed(c, "http://localhost:9999/other"), false);
  assert.equal(oauth.redirectAllowed(c, "http://127.0.0.1:9999/callback"), false, "a different loopback host is a different registration");
  assert.equal(oauth.redirectAllowed(c, "https://app.example/cb"), true);
  assert.equal(oauth.redirectAllowed(c, "https://app.example/cb?x=1"), false);
  assert.equal(oauth.redirectAllowed(c, "https://app.example.evil.io/cb"), false);
});

async function authorizedClient() {
  const reg = await oauth.registerClient({ name: "Claude Code", redirectUris: ["http://localhost:7777/callback"], ip: null });
  assert.ok("client" in reg);
  const verifier = randomHex(32);
  const q = { client_id: reg.client.id, redirect_uri: "http://localhost:7777/callback", response_type: "code", state: "st-1", scope: "read write", code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" };
  const check = await oauth.readAuthorizeRequest(q);
  assert.ok(check.ok);
  const who = (await authenticateRequest(req({ cookie: cookieOf((await startSession(ownerId, req())).setCookie) })))!.principal;
  const redirect = new URL(await oauth.decideAuthorize(check.request, who, true));
  assert.equal(redirect.searchParams.get("state"), "st-1");
  return { client: reg.client, verifier, code: redirect.searchParams.get("code")!, q };
}

test("oauth: authorize rejects what it must, without redirecting to an unverified address", async () => {
  const none = await oauth.readAuthorizeRequest({ client_id: "phdc_doesnotexist000000000", redirect_uri: "https://evil.example/cb", response_type: "code" });
  assert.ok(!none.ok && !none.redirect, "an unknown client is shown an error, not redirected");
  const reg = await oauth.registerClient({ name: "App", redirectUris: ["https://app.example/cb"], ip: null });
  assert.ok("client" in reg);
  const wrong = await oauth.readAuthorizeRequest({ client_id: reg.client.id, redirect_uri: "https://evil.example/cb", response_type: "code" });
  assert.ok(!wrong.ok && !wrong.redirect);
  const noPkce = await oauth.readAuthorizeRequest({ client_id: reg.client.id, redirect_uri: "https://app.example/cb", response_type: "code", state: "s" });
  assert.ok(!noPkce.ok && noPkce.redirect?.startsWith("https://app.example/cb?error=invalid_request"));
  const plain = await oauth.readAuthorizeRequest({ client_id: reg.client.id, redirect_uri: "https://app.example/cb", response_type: "code", code_challenge: "x".repeat(43), code_challenge_method: "plain" });
  assert.ok(!plain.ok && plain.redirect, "plain PKCE is not accepted");
  assert.ok("error" in (await oauth.registerClient({ name: "Bad", redirectUris: ["http://example.com/cb"], ip: null })));
});

test("oauth: code + PKCE → tokens; the code works once; a wrong verifier gets nothing", async () => {
  const a = await authorizedClient();
  const wrong = await oauth.grantToken({ grant_type: "authorization_code", code: a.code, client_id: a.client.id, redirect_uri: a.q.redirect_uri, code_verifier: randomHex(32) });
  assert.equal(wrong.status, 400);
  const burned = await oauth.grantToken({ grant_type: "authorization_code", code: a.code, client_id: a.client.id, redirect_uri: a.q.redirect_uri, code_verifier: a.verifier });
  assert.equal(burned.status, 400, "the failed attempt used the code up — a guesser gets one try");

  const b = await authorizedClient();
  const ok = await oauth.grantToken({ grant_type: "authorization_code", code: b.code, client_id: b.client.id, redirect_uri: b.q.redirect_uri, code_verifier: b.verifier });
  assert.equal(ok.status, 200);
  const access = ok.body.access_token as string;
  assert.match(access, /^phd_at_/);
  const p = await principalForToken(access);
  assert.equal(p?.userId, ownerId);
  assert.deepEqual(p?.scopes, ["read", "write"], "OAuth never hands out admin");
  assert.equal(await principalForToken(ok.body.refresh_token as string), null, "a refresh token is not a bearer credential");

  const replay = await oauth.grantToken({ grant_type: "authorization_code", code: b.code, client_id: b.client.id, redirect_uri: b.q.redirect_uri, code_verifier: b.verifier });
  assert.equal(replay.status, 400);
  assert.equal(await principalForToken(access), null, "replaying a code revokes what the first redemption issued");
});

test("oauth: refresh rotates; presenting a used refresh token ends the whole grant", async () => {
  const a = await authorizedClient();
  const first = await oauth.grantToken({ grant_type: "authorization_code", code: a.code, client_id: a.client.id, redirect_uri: a.q.redirect_uri, code_verifier: a.verifier });
  assert.equal(first.status, 200);
  const second = await oauth.grantToken({ grant_type: "refresh_token", refresh_token: first.body.refresh_token as string, client_id: a.client.id });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.refresh_token, first.body.refresh_token);
  assert.equal(await principalForToken(first.body.access_token as string), null, "the old access token died with its refresh token");
  assert.ok(await principalForToken(second.body.access_token as string));

  const clients = await oauth.listConnectedClients({ userId: ownerId });
  assert.ok(clients.some((c) => c.clientId === a.client.id && c.redirectHosts[0] === "localhost:7777"));

  const stolen = await oauth.grantToken({ grant_type: "refresh_token", refresh_token: first.body.refresh_token as string, client_id: a.client.id });
  assert.equal(stolen.status, 400);
  assert.equal(await principalForToken(second.body.access_token as string), null, "re-use revokes the family");
  const after = await oauth.grantToken({ grant_type: "refresh_token", refresh_token: second.body.refresh_token as string, client_id: a.client.id });
  assert.equal(after.status, 400);
});

test("oauth device flow: pending → approved → one device token; denial and re-use are refused", async () => {
  const start = await oauth.startDeviceFlow({ clientName: "phd on laptop", scope: "read write", origin: "https://phd.example.com", ip: null });
  assert.equal(start.verification_uri, "https://phd.example.com/activate");
  const deviceCode = start.device_code as string;
  const userCode = start.user_code as string;

  const pending = await oauth.grantToken({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode });
  assert.deepEqual(pending.body, { error: "authorization_pending" });
  const fast = await oauth.grantToken({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode });
  assert.deepEqual(fast.body, { error: "slow_down" });

  assert.equal((await oauth.describeDeviceRequest(userCode.toLowerCase()))?.clientName, "phd on laptop");
  assert.equal(await oauth.describeDeviceRequest("BBBB-BBBB"), null);
  const who = (await authenticateRequest(req({ cookie: cookieOf((await startSession(ownerId, req())).setCookie) })))!.principal;
  assert.equal(await oauth.decideDevice(userCode, who, true, "Work laptop"), true);
  assert.equal(await oauth.decideDevice(userCode, who, true), false, "a decided code cannot be decided again");

  const ok = await oauth.grantToken({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode });
  assert.equal(ok.status, 200);
  assert.match(ok.body.access_token as string, /^phd_dev_/);
  const p = await principalForToken(ok.body.access_token as string);
  assert.equal(p?.name, "Work laptop");
  assert.equal(p?.userId, ownerId);
  const again = await oauth.grantToken({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode });
  assert.equal(again.status, 400);

  const denied = await oauth.startDeviceFlow({ clientName: "x", origin: "https://phd.example.com", ip: null });
  await oauth.decideDevice(denied.user_code as string, who, false);
  assert.deepEqual((await oauth.grantToken({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: denied.device_code as string })).body.error, "access_denied");

  await oauth.revokePresented(ok.body.access_token as string);
  assert.equal(await principalForToken(ok.body.access_token as string), null);
});
