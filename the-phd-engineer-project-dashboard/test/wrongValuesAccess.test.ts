/**
 * Who may come in, with what and for how long (#card1797). A name or a value that a route could not use was left out here too: a
 * program that asked for "readonly" could write, a limit of one browser was no limit, and the token of a private server went to
 * gitlab.com. `wrongWorld.ts` has the workspace that every row leaves as it was.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
const { ask, at, DONE, everything, refuses, SAVED, store } = await import("./wrongWorld");
const { createInvite, listInvites } = await import("../src/lib/auth/invites");
const { startSession } = await import("../src/lib/auth/sessions");
const { findTokenByRaw, mintToken } = await import("../src/lib/auth/tokens");
const { PRINCIPAL_HEADER, signPrincipal } = await import("../src/lib/auth/principal");
const { getUser, scopesForRole } = await import("../src/lib/auth/users");
const { pkceChallenge } = await import("../src/lib/auth/crypto");
const { sealForgeToken } = await import("../src/lib/forgeAuth");
const oauth = await import("../src/lib/auth/oauthServer");
const deviceCode = await import("../src/app/api/oauth/device/code/route"), token = await import("../src/app/api/oauth/token/route");

type Body = Record<string, unknown>;
const BACK = "http://localhost:7777/callback", VERIFIER = "v".repeat(64), PASSWORD = "a long made-up password";
/** What the consent page sends. "CLIENT" is the id of the app, as `refuses` fills it in. */
const CONSENT = { client_id: "CLIENT", redirect_uri: BACK, response_type: "code", scope: "read", code_challenge: pkceChallenge(VERIFIER), code_challenge_method: "S256", state: "s", approve: true };

/** What a program sends to `/api/oauth`. */
const post = (handler: (r: Request) => Promise<Response>, sent: Body, type = "application/json") => handler(new Request("https://phd.example.com/api/oauth", {
  method: "POST", headers: { "content-type": type }, body: type === "application/json" ? JSON.stringify(sent) : new URLSearchParams(sent as Record<string, string>).toString(),
}));

/** GitHub and GitLab: whoever is asked is written down, and says that every token is right. */
const realFetch = globalThis.fetch;
const asked: string[] = [];
globalThis.fetch = (async (url: string | URL | Request) => {
  asked.push(String(url));
  return Response.json({ id: 7, login: "ada-dev", username: "ada-dev" }, { headers: { "x-oauth-scopes": "repo" } });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

/** Everything that is stored, as soon as it rests: the audit trail is written after the answer, and a real database takes a moment. */
async function atRest(): Promise<string> {
  for (let was = await everything(); ;) {
    await new Promise((r) => setTimeout(r, 25));
    const now = await everything();
    if (now === was) return now;
    was = now;
  }
}

/** The code that a computer shows in the terminal, and the secret one that it asks with. */
const waiting = async (scope: unknown = "read write") => (await oauth.startDeviceFlow({ clientName: "phd on laptop", scope, origin: "https://phd.example.com", ip: null })) as { user_code: string; device_code: string };
before(async () => {
  const app = await oauth.registerClient({ name: "An app", redirectUris: [BACK], ip: null }), { code, invite } = await createInvite("eve@example.com", "member", "Ada");
  const account = await store.createForgeCredential({ label: "Work", host: "github", tokenType: "classic", tokenEnc: sealForgeToken("a-made-up-token", "https://api.github.com", "7"), tokenTail: "oken", username: "ada-dev" });
  assert.ok("client" in app);
  for (let i = 0; i < 2; i++) await startSession(at.bob, new Request("https://phd.example.com/login"));
  await mintToken({ kind: "oauth_refresh", name: "An app", userId: at.bob, scopes: ["read"], clientId: app.client.id, family: "fam_bob" });
  Object.assign(at, { client: app.client.id, invitation: code, invite: invite.id, account: account.id, code: (await waiting()).user_code });
  await atRest();
});

const LONG = "n".repeat(81), TOO_LONG = /^The name is too long: 81 characters, and 80 is the most\. Nothing was saved\.$/;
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
  // Accounts at GitHub and GitLab.
  ["the address of the own server, misspelt", "POST", "settings/forge", "none", { host: "gitlab", tokenType: "pat", token: "glpat-made-up", serverurl: "https://git.example.com" }, DONE],
  ["the address of the own server as a list", "POST", "settings/forge", "none", { host: "gitlab", tokenType: "pat", token: "glpat-made-up", serverUrl: ["https://git.example.com"] }, SAVED],
  ["a check, written with a capital", "POST", "settings/forge", "none", { host: "gitlab", tokenType: "pat", token: "glpat-made-up", action: "Test" }, SAVED],
  ["a check in another word", "POST", "settings/forge", "none", { host: "github", tokenType: "classic", token: "ghp_made_up", action: "check" }, SAVED],
  ["a kind of token that GitLab does not have", "POST", "settings/forge", "none", { host: "gitlab", tokenType: "classic", token: "glpat-made-up" }, SAVED],
  ["a kind of token that GitHub does not have", "POST", "settings/forge", "none", { host: "github", tokenType: "pat", token: "ghp_made_up" }, SAVED],
  ["another provider", "POST", "settings/forge", "none", { host: "GitHub", tokenType: "classic", token: "ghp_made_up" }, SAVED],
  ["a check, written with a capital", "PATCH", "settings/forge/[id]", "account", { tokenType: "classic", token: "ghp_made_up", action: "Test" }, SAVED],
  ["another provider", "PATCH", "settings/forge/[id]", "account", { host: "gitlab", tokenType: "classic", token: "ghp_made_up" }, SAVED],
  ["another server", "PATCH", "settings/forge/[id]", "account", { serverUrl: "https://git.example.com", tokenType: "classic", token: "ghp_made_up" }, SAVED],
  ["the settings, written with a capital", "POST", "settings/forge/github", "none", { source: "Settings", accessToken: "gho_made_up" }, SAVED],
  // The two answers of a person to a program.
  ...["true", "false", 1, null, undefined].flatMap((approve) => [
    [`${JSON.stringify(approve) ?? "nothing"} for yes or no`, "POST", "access/device/decision", "none", { user_code: "CODE", approve }, /^approve must be true or false\. Nothing was saved\.$/],
    [`${JSON.stringify(approve) ?? "nothing"} for yes or no`, "POST", "access/oauth/decision", "none", { ...CONSENT, approve }, /^approve must be true or false\. Nothing was saved\.$/],
  ] as import("./wrongWorld").Row[]),
  ["permissions as a list", "POST", "access/oauth/decision", "none", { ...CONSENT, scope: ["read"] }, /^scope must be a text\. Nothing was saved\.$/],
  ["permissions under a wrong name", "POST", "access/oauth/decision", "none", { ...CONSENT, scope: undefined, scopes: "read" }, DONE],
  // Names.
  ["a name that is too long", "POST", "access/tokens", "none", { name: LONG, scope: "read" }, TOO_LONG],
  ["a name that is too long", "PATCH", "access/users/[id]", "bob", { name: LONG }, TOO_LONG],
  ["a name that is much too long", "PATCH", "access/users/[id]", "bob", { name: "n".repeat(5000) }, /^The name is too long: 5,000 characters, /],
  ["a name that is too long", "POST", "access/device/decision", "none", { user_code: "CODE", approve: true, name: LONG }, TOO_LONG],
  ["a name that is no text", "POST", "access/device/decision", "none", { user_code: "CODE", approve: true, name: ["Desk"] }, /^name must be a text\. Nothing was saved\.$/],
  ["a name that is too long", "POST", "auth/join", "none", { code: "INVITATION", name: LONG, password: PASSWORD }, TOO_LONG],
  ["a name that is no text", "POST", "auth/join", "none", { code: "INVITATION", name: 5, password: PASSWORD }, SAVED],
  ["a name that is too long", "POST", "auth/setup", "none", { name: LONG, email: "eve@example.com", password: PASSWORD }, TOO_LONG],
  ["a name that is no text", "POST", "auth/setup", "none", { name: 5, email: "eve@example.com", password: PASSWORD }, SAVED],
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

test("nobody was asked with one of these tokens", () => assert.deepEqual(asked, []));

test("what is not there is not deleted: an invitation and a Git account answer 404 the second time, and with a wrong id", async () => {
  const say = (r: { status: number; error: string }) => [r.status, r.error];
  const { invite } = await createInvite("mia@example.com", "member", "Ada"), other = (await store.createForgeCredential({ label: "Old", host: "gitlab", tokenType: "pat", tokenEnc: "x", tokenTail: "x", username: null })).id;
  for (const [route, id, wrong, gone] of [
    ["access/invites/[id]", invite.id, ["mia@example.com", "0".repeat(40)], "This invitation is not there any more. It was used or revoked. Nothing was deleted."],
    ["settings/forge/[id]", other, ["no-such-account"], "This account is not saved any more. Nothing was deleted."],
  ] as const) {
    const was = await atRest();
    for (const no of wrong) assert.deepEqual(say(await ask("DELETE", route, no, undefined)), [404, gone]);
    assert.equal(await atRest(), was);
    assert.deepEqual(say(await ask("DELETE", route, id, undefined)), [200, ""]);
    const without = await atRest();
    assert.deepEqual(say(await ask("DELETE", route, id, undefined)), [404, gone]);
    assert.equal(await atRest(), without);
  }
  assert.deepEqual((await listInvites()).map((i) => i.email), ["eve@example.com"], "the other invitation still waits");
});

test("a person who was removed meanwhile: a change and a second removal say so, and nothing changes", async () => {
  const was = await atRest(), gone = "This person has no account any more. Nothing was ";
  for (const [method, body, end] of [["PATCH", { role: "member" }, "saved."], ["DELETE", undefined, "deleted."]] as const) {
    const r = await ask(method, "access/users/[id]", "u_nobody", body);
    assert.deepEqual([r.status, r.error], [404, gone + end]);
  }
  assert.equal(await atRest(), was);
});

test('an app that nobody connected is not disconnected: the answer was "ok", with a line in the list of what was done', async () => {
  const was = await atRest();
  for (const query of ["", "?all=1"]) assert.deepEqual(await ask("DELETE", "access/clients/[clientId]", "no-such-app", undefined, query).then((r) => [r.status, r.error]), [404, "There is no such app. Nothing was done."]);
  assert.equal(await atRest(), was);
});

test("a member who ends an app for everybody is refused, and it is not ended for the member alone", async () => {
  const { DELETE } = await import("../src/app/api/access/clients/[clientId]/route"), was = await atRest();
  const bob = signPrincipal({ kind: "user", userId: at.bob, name: "Bob", email: "bob@example.com", role: "member", scopes: scopesForRole("member"), tokenId: null, deviceId: null });
  const r = await DELETE(new Request(`https://phd.example.com/api/access/clients/${at.client}?all=1`, { method: "DELETE", headers: { [PRINCIPAL_HEADER]: bob } }), { params: Promise.resolve({ clientId: at.client }) });
  assert.equal(r.status, 403);
  assert.equal(await atRest(), was);
});

test("a name of 80 characters is kept whole everywhere, also one of pictures, and a refused one before it is no try", async () => {
  const name = `${"é🌾".repeat(39)}fi`, long = `${name}!`;   // 80 characters, and 119 in `length`
  assert.equal([...name].length, 80);
  const { code } = await createInvite("kim@example.com", "member", "Ada"), { user_code, device_code } = await waiting();
  for (const [route, id, method, sent, kept] of [
    ["access/tokens", "", "POST", { scope: "read" }, (r: Body) => (r.token as Body).name],
    ["access/users/[id]", at.bob, "PATCH", {}, async (r: Body) => (r.user as Body).name === name && (await getUser(at.bob))!.name],
    ["auth/join", "", "POST", { code, password: PASSWORD }, (r: Body) => (r.user as Body).name],
    ["access/device/decision", "", "POST", { user_code, approve: true }, async () => (await (await post(token.POST, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code })).json()).device_name],
  ] as const) {
    for (let i = 0; i < 21; i++) assert.equal((await ask(method, route, id, { ...sent, name: long })).status, 413, route);
    const r = await ask(method, route, id, { ...sent, name: `  ${name} ` });
    assert.ok(r.status === 200 || r.status === 201, `${route}: ${r.error}`);
    assert.equal(await kept(r.body), name, route);
  }
});

test("false declines a computer and an app, and true lets them in", async () => {
  const { user_code, device_code } = await waiting(), poll = async (code: string) => (await (await post(token.POST, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: code })).json()).error;
  assert.deepEqual((await ask("POST", "access/device/decision", "", { user_code, approve: false })).body, { ok: true, approved: false });
  assert.equal(await poll(device_code), "access_denied");
  assert.match(String((await ask("POST", "access/oauth/decision", "", { ...CONSENT, client_id: at.client, approve: false })).body.redirect), /\?error=access_denied&/);
  assert.match(String((await ask("POST", "access/oauth/decision", "", { ...CONSENT, client_id: at.client })).body.redirect), /\?code=\w+&state=s$/);
});

/* ── what a program may do ── */

test("a permission that nobody knows is no permission, and what programs send by themselves asks for nothing", () => {
  for (const scope of ["readonly", "READ", "read-only", "admin", "readonly offline_access", '["read"]', ["read"], 5, true, {}]) assert.equal(oauth.parseScope(scope), null, JSON.stringify(scope));
  for (const scope of ["read", " read ", "read offline_access", "read readonly", "openid,read"]) assert.deepEqual(oauth.parseScope(scope), ["read"], scope);
  for (const scope of [undefined, null, "", "  ", "read write", "write", "write admin", "openid profile email", "offline_access", "claudeai"]) assert.deepEqual(oauth.parseScope(scope), ["read", "write"], String(scope));
});

test("a program that asks for a permission nobody knows is refused where it asks: consent, its answer, a new computer", async () => {
  const query = { ...CONSENT, client_id: at.client, scope: "readonly", approve: undefined }, was = await atRest();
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
  // A body that nobody can read asks for something as well. One that is empty asks for everything.
  const raw = (body: string) => deviceCode.POST(new Request("https://phd.example.com/api/oauth/device/code", { method: "POST", headers: { "content-type": "application/json" }, body }));
  for (const body of ['{scope: "read"}', `{"scope":"read","client_name":"${"n".repeat(70_000)}"}`]) {
    const r = await raw(body);
    assert.deepEqual([r.status, await r.json()], [400, { error: "invalid_request", error_description: "The request cannot be read. Nothing was done." }]);
  }
  assert.equal(await atRest(), was);
  for (const body of ["", "{}"]) assert.equal((await oauth.describeDeviceRequest((await (await raw(body)).json()).user_code))!.scope.join(), "read,write");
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
