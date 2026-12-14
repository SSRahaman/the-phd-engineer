import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { Principal } from "../src/lib/auth/principal";

/*
  The flows the auth hardening must not break, driven through their route handlers in the order a
  real client calls them: `phd login` (device flow, approved at /activate), an MCP client (dynamic
  registration → consent → code + PKCE → refresh → revoke), and the Access page's own reads.

  >>> WHY a separate file: the security tests next to it prove each door is shut; this one proves
  the people who are SUPPOSED to come in still do. The proxy is stood in for by signing the
  principal the way src/proxy.ts does after it authenticated the request.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth-flows";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";

const setup = await import("../src/app/api/auth/setup/route");
const login = await import("../src/app/api/auth/login/route");
const me = await import("../src/app/api/auth/me/route");
const deviceCode = await import("../src/app/api/oauth/device/code/route");
const tokenEndpoint = await import("../src/app/api/oauth/token/route");
const revoke = await import("../src/app/api/oauth/revoke/route");
const register = await import("../src/app/api/oauth/register/route");
const deviceLookup = await import("../src/app/api/access/device/route");
const deviceDecision = await import("../src/app/api/access/device/decision/route");
const consent = await import("../src/app/api/access/oauth/decision/route");
const accessTokens = await import("../src/app/api/access/tokens/route");
const accessSessions = await import("../src/app/api/access/sessions/route");
const accessClients = await import("../src/app/api/access/clients/route");
const devices = await import("../src/app/api/devices/route");
const deviceOne = await import("../src/app/api/devices/[id]/route");
const { authenticateRequest, principalForToken } = await import("../src/lib/auth/authenticate");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const { pkceChallenge, randomHex } = await import("../src/lib/auth/crypto");
const { safeNext } = await import("../src/lib/auth/http");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores } = await import("../src/lib/store");
after(() => resetStores());

const SITE = "https://phd.example.com";
const OWNER = { email: "owner@example.com", password: "the owner's long password" };
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
const as = (p: Principal) => ({ [PRINCIPAL_HEADER]: signPrincipal(p) });
const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

let ownerCookie = "";
let owner: Principal;

test("the owner claims the workspace and signs in with a password", async () => {
  const claim = await setup.POST(new Request(`${SITE}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify({ setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", ...OWNER }) }));
  assert.equal(claim.status, 200, await claim.clone().text());
  const r = await login.POST(new Request(`${SITE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: SITE }, body: JSON.stringify(OWNER) }));
  assert.equal(r.status, 200);
  ownerCookie = cookies(r);
  const auth = await authenticateRequest(new Request(`${SITE}/`, { headers: { cookie: ownerCookie } }));
  assert.equal(auth?.via, "cookie");
  owner = auth!.principal;
});

test("phd login: device code → approved at /activate → device token → registers its machine → /api/auth/me", async () => {
  const start = await (await deviceCode.POST(new Request(`${SITE}/api/oauth/device/code`, form({ client_name: "phd on laptop", scope: "read write" })))).json();
  assert.ok(start.user_code && start.device_code);
  assert.equal(start.verification_uri, `${SITE}/activate`);
  // /activate behind sign-in: the proxy sends the visitor to /login?next=/activate?code=… and back
  assert.equal(safeNext(`/activate?code=${start.user_code}`), `/activate?code=${start.user_code}`);

  const look = await deviceLookup.GET(new Request(`${SITE}/api/access/device?code=${start.user_code}`, { headers: as(owner) }));
  assert.equal(look.status, 200, await look.clone().text());
  const ok = await deviceDecision.POST(new Request(`${SITE}/api/access/device/decision`, { method: "POST", headers: { "content-type": "application/json", ...as(owner) }, body: JSON.stringify({ user_code: start.user_code, approve: true, name: "Work laptop" }) }));
  assert.equal(ok.status, 200, await ok.clone().text());

  const t = await (await tokenEndpoint.POST(new Request(`${SITE}/api/oauth/token`, form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: start.device_code })))).json();
  assert.match(t.access_token, /^phd_dev_/);
  const asDevice = (await principalForToken(t.access_token))!;
  const reg = await devices.POST(new Request(`${SITE}/api/devices`, { method: "POST", headers: { "content-type": "application/json", ...as(asDevice) }, body: JSON.stringify({ id: "dev_laptop_0001", name: "Work laptop" }) }));
  assert.equal(reg.status, 200, await reg.clone().text());
  evictAllCredentials();
  const bound = (await principalForToken(t.access_token))!;
  assert.equal(bound.deviceId, "dev_laptop_0001", "the token is bound to its device");
  // `phd status` checks its token here; the route authenticates the bearer header itself
  const who = await (await me.GET(new Request(`${SITE}/api/auth/me`, { headers: { authorization: `Bearer ${t.access_token}` } }))).json();
  assert.equal(who.kind, "token");
  assert.equal(who.deviceId, "dev_laptop_0001");
  assert.equal((await deviceOne.PATCH(new Request(`${SITE}/api/devices/dev_laptop_0001`, { method: "PATCH", headers: { "content-type": "application/json", ...as(owner) }, body: JSON.stringify({ name: "Laptop" }) }), { params: Promise.resolve({ id: "dev_laptop_0001" }) })).status, 200, "its person renames it in Devices");

  // `phd logout` revokes its own token at the RFC 7009 endpoint
  assert.equal((await revoke.POST(new Request(`${SITE}/api/oauth/revoke`, form({ token: t.access_token })))).status, 200);
  evictAllCredentials();
  assert.equal(await principalForToken(t.access_token), null);
});

test("an MCP client: register → consent → code + PKCE → refresh → the person disconnects it", async () => {
  const client = await (await register.POST(new Request(`${SITE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude Code", redirect_uris: ["http://localhost:7777/callback"], token_endpoint_auth_method: "none" }) }))).json();
  const verifier = randomHex(32);
  const authorize = { client_id: client.client_id, redirect_uri: "http://localhost:7777/callback", response_type: "code", state: "st-9", scope: "read write", code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" };
  // signed out, /oauth/authorize sends the browser to /login?next=<itself>; the whole query survives
  const back = `/oauth/authorize?${new URLSearchParams(authorize).toString()}`;
  assert.equal(safeNext(back), back);

  const decided = await (await consent.POST(new Request(`${SITE}/api/access/oauth/decision`, { method: "POST", headers: { "content-type": "application/json", ...as(owner) }, body: JSON.stringify({ ...authorize, approve: true }) }))).json();
  const code = new URL(decided.redirect).searchParams.get("code")!;
  const pair = await (await tokenEndpoint.POST(new Request(`${SITE}/api/oauth/token`, form({ grant_type: "authorization_code", code, client_id: client.client_id, redirect_uri: authorize.redirect_uri, code_verifier: verifier })))).json();
  assert.match(pair.access_token, /^phd_at_/);
  const next = await tokenEndpoint.POST(new Request(`${SITE}/api/oauth/token`, form({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: client.client_id })));
  assert.equal(next.status, 200);
  const fresh = await next.json();
  assert.ok(await principalForToken(fresh.access_token));

  const listed = await (await accessClients.GET(new Request(`${SITE}/api/access/clients`, { headers: as(owner) }))).json();
  assert.ok(listed.clients.some((c: { clientId: string }) => c.clientId === client.client_id), "the Access page lists the app");
  const tokens = await (await accessTokens.GET(new Request(`${SITE}/api/access/tokens`, { headers: as(owner) }))).json();
  assert.ok(tokens.tokens.some((t: { clientId: string | null }) => t.clientId === client.client_id), "and its live access token");
  const sessions = await (await accessSessions.GET(new Request(`${SITE}/api/access/sessions`, { headers: { cookie: ownerCookie, ...as(owner) } }))).json();
  assert.ok(sessions.sessions.length >= 1, "and the owner's browser sessions");

  const { DELETE } = await import("../src/app/api/access/clients/[clientId]/route");
  const gone = await (await DELETE(new Request(`${SITE}/api/access/clients/${client.client_id}`, { method: "DELETE", headers: as(owner) }), { params: Promise.resolve({ clientId: client.client_id }) })).json();
  assert.ok(gone.revoked >= 2, JSON.stringify(gone));
  evictAllCredentials();
  assert.equal(await principalForToken(fresh.access_token), null);
});
