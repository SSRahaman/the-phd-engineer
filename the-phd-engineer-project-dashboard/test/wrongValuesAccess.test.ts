/**
 * Who may come in, with what and for how long (#card1797). A name or a value that a route could not use was left out here too: a
 * program that asked for "readonly" could write, a limit of one browser was no limit, and the token of a private server went to
 * gitlab.com. `wrongWorld.ts` has the workspace that every row leaves as it was.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
const { ask, at, documents, DONE, refuses, SAVED } = await import("./wrongWorld");
const { startSession } = await import("../src/lib/auth/sessions");
const { findTokenByRaw, mintToken } = await import("../src/lib/auth/tokens");
const { pkceChallenge } = await import("../src/lib/auth/crypto");
const oauth = await import("../src/lib/auth/oauthServer");
const deviceCode = await import("../src/app/api/oauth/device/code/route"), token = await import("../src/app/api/oauth/token/route");

const BACK = "http://localhost:7777/callback", VERIFIER = "v".repeat(64);
/** What the consent page sends. "CLIENT" is the id of the app, as `refuses` fills it in. */
const CONSENT = { client_id: "CLIENT", redirect_uri: BACK, response_type: "code", scope: "read", code_challenge: pkceChallenge(VERIFIER), code_challenge_method: "S256", state: "s", approve: true };

before(async () => {
  const app = await oauth.registerClient({ name: "An app", redirectUris: [BACK], ip: null });
  assert.ok("client" in app);
  for (let i = 0; i < 2; i++) await startSession(at.bob, new Request("https://phd.example.com/login"));
  await mintToken({ kind: "oauth_refresh", name: "An app", userId: at.bob, scopes: ["read"], clientId: app.client.id, family: "fam_bob" });
  at.client = app.client.id;
});

refuses([
  // The settings for all sign-ins.
  ["one browser for each person, under a wrong name", "PUT", "access/sign-in", "none", { sessionDays: 7, multiSessions: false }, DONE],
  ["at most three browsers, under a wrong name", "PUT", "access/sign-in", "none", { sessionDays: 7, maxSession: 3 }, DONE],
  ["a way in that does not exist", "PUT", "access/sign-in", "none", { sessionDays: 7, methods: { passkey: true } }, SAVED],
  ["ways in that are no switches", "PUT", "access/sign-in", "none", { sessionDays: 7, methods: ["password"] }, SAVED],
  ["a switch in words for a way in", "PUT", "access/sign-in", "none", { sessionDays: 7, methods: { google: "off" } }, SAVED],
  ["a switch in words", "PUT", "access/sign-in", "none", { sessionDays: 7, multipleSessions: "no" }, SAVED],
  ["a limit of one browser", "PUT", "access/sign-in", "none", { sessionDays: 7, maxSessions: 1 }, SAVED],
  ["a sign-in of a year", "PUT", "access/sign-in", "none", { maxSessions: 3, sessionDays: 365 }, SAVED],
  // What every route does since `readJson` and `wrongQuery` know the names (lib/api.ts).
  ["permissions under a wrong name", "POST", "access/tokens", "none", { name: "CI", scopes: ["read"] }, DONE],
  ["an end under a wrong name", "POST", "access/tokens", "none", { name: "CI", scope: "read", expiresIn: 7 }, DONE],
  ["a switch under a wrong name", "PATCH", "access/users/[id]", "bob", { role: "member", disable: true }, DONE],
  ["a switch in words", "PATCH", "access/users/[id]", "bob", { role: "member", disabled: "true" }, /^disabled must be true or false\. Nothing was saved\.$/],
  ["a person under a wrong name", "DELETE", "access/sessions", "none", undefined, DONE, "?userId=u_bob"],
  ["a person without an id", "DELETE", "access/sessions", "none", undefined, DONE, "?user=%20"],
  ["everybody in other words", "DELETE", "access/clients/[clientId]", "client", undefined, DONE, "?all=true"],
  ["days under a wrong name", "PUT", "files/settings", "none", { binRetention: 0 }, DONE],
  ["days under a wrong name beside a right one", "PUT", "files/settings", "none", { binRetentionDays: 365, attachmentRetention: 0 }, DONE],
]);

/* ── what a program may do ── */

const post = (handler: (r: Request) => Promise<Response>, sent: Record<string, unknown>, type = "application/json") => handler(new Request("https://phd.example.com/api/oauth", {
  method: "POST", headers: { "content-type": type }, body: type === "application/json" ? JSON.stringify(sent) : new URLSearchParams(sent as Record<string, string>).toString(),
}));

test("a permission that nobody knows is no permission, and what programs send by themselves asks for nothing", () => {
  for (const scope of ["readonly", "READ", "read-only", "admin", "readonly offline_access", '["read"]', ["read"], 5, true, {}]) assert.equal(oauth.parseScope(scope), null, JSON.stringify(scope));
  for (const scope of ["read", " read ", "read offline_access", "read readonly", "openid,read"]) assert.deepEqual(oauth.parseScope(scope), ["read"], scope);
  for (const scope of [undefined, null, "", "  ", "read write", "write", "write admin", "openid profile email", "offline_access", "claudeai"]) assert.deepEqual(oauth.parseScope(scope), ["read", "write"], String(scope));
});

test("a program that asks for a permission nobody knows is refused where it asks: consent, its answer, a new computer", async () => {
  const query = { ...CONSENT, client_id: at.client, scope: "readonly", approve: undefined }, was = JSON.stringify(await documents());
  const shown = await oauth.readAuthorizeRequest(query);
  assert.ok(!shown.ok);
  assert.equal(shown.message, "The app asked for a permission that this dashboard does not have. It can ask for read or write.");
  assert.match(shown.redirect!, /^http:\/\/localhost:7777\/callback\?error=invalid_scope&.*&state=s$/);
  const answered = await ask("POST", "access/oauth/decision", "", { ...query, approve: true });
  assert.deepEqual([answered.status, answered.body], [200, { redirect: shown.redirect }], "and no code goes to the app");
  for (const [scope, type] of [["readonly", undefined], [["read"], undefined], ["readonly", "application/x-www-form-urlencoded"]] as const) {
    const r = await post(deviceCode.POST, { client_name: "phd on laptop", scope }, type);
    assert.deepEqual([r.status, await r.json()], [400, { error: "invalid_scope", error_description: `${shown.message} Nothing was done.` }]);
  }
  assert.equal(JSON.stringify(await documents()), was);
});

test("a refresh with a permission nobody knows spends nothing: the same token works after it, for what the app may do", async () => {
  const { redirect } = (await ask("POST", "access/oauth/decision", "", { ...CONSENT, client_id: at.client, scope: "read write" })).body, code = new URL(String(redirect)).searchParams.get("code");
  const first = await (await post(token.POST, { grant_type: "authorization_code", code, client_id: at.client, redirect_uri: BACK, code_verifier: VERIFIER })).json();
  const again = (scope: unknown) => post(token.POST, { grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: at.client, scope });
  for (const scope of ["readonly", ["read"]]) {
    const r = await again(scope), said = await r.json();
    assert.deepEqual([r.status, said.error], [400, "invalid_scope"]);
    assert.match(said.error_description, DONE);
  }
  const less = await (await again("read")).json();
  assert.equal(less.scope, "read");
  assert.deepEqual((await findTokenByRaw(less.access_token))!.scopes, "read");
});
