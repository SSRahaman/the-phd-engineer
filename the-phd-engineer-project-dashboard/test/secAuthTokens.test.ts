import "./quarterHour";
import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  Revoking and listing tokens must reach EVERY live row, however many dead ones sit beside it.

  >>> WHY: revoked and rotated rows are kept for 30 days, and every OAuth refresh leaves two. The
  queries used to read the first 1,000 rows by document id (= SHA-256 of the raw token) without
  asking for live ones only — and a holder knows the hash of every token it was issued, so it could
  keep refreshing until its live pair sorted past row 1,000. From then on Disconnect, "revoke" in
  Access, refresh-reuse detection and disabling the person all missed it.

  Each case below builds that state directly: 1,100 dead rows in one grant, then live rows whose
  ids sort after the 1,000th dead one (checked, not assumed).
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth-tokens";
process.env.PHD_AUTH = "required";

const oauth = await import("../src/lib/auth/oauthServer");
const { principalForToken } = await import("../src/lib/auth/authenticate");
const { ACCESS_TOKEN_MS, REFRESH_TOKEN_MS, listTokens, mintToken, revokeTokensWhere } = await import("../src/lib/auth/tokens");
const { createUser, patchUser } = await import("../src/lib/auth/users");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const { pkceChallenge, randomHex } = await import("../src/lib/auth/crypto");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const tokenRoute = await import("../src/app/api/access/tokens/[tid]/route");
const tokenEndpoint = await import("../src/app/api/oauth/token/route");
const { getDocStore, resetStores } = await import("../src/lib/store");
after(() => resetStores());

const TOKENS = "tokens";
type Minted = Awaited<ReturnType<typeof mintToken>>;

async function bloatedGrant(label: string) {
  const docs = await getDocStore();
  const user = (await createUser({ email: `${label}@example.com`, name: label, role: "owner", passwordHash: null }))!;
  const reg = await oauth.registerClient({ name: `App ${label}`, redirectUris: ["https://app.example/cb"], ip: null });
  assert.ok("client" in reg);
  const family = `fam_${label}`;
  const grant = { name: `App ${label}`, userId: user.id, scopes: ["read", "write"], clientId: reg.client.id, family };
  const now = new Date().toISOString();
  const kill = (m: Minted, rotated: boolean) => docs.patch(TOKENS, m.token.id, { revokedAt: now, ...(rotated ? { rotated: true, uses: 1 } : {}) });

  // What ~550 refreshes leave behind: rotated refresh tokens and revoked access tokens.
  const dead: Minted[] = [];
  for (let i = 0; i < 1100; i++) {
    const m = await mintToken({ kind: i % 2 ? "oauth_access" : "oauth_refresh", ...grant, ttlMs: i % 2 ? ACCESS_TOKEN_MS : REFRESH_TOKEN_MS });
    await kill(m, m.token.kind === "oauth_refresh");
    dead.push(m);
  }
  const bar = dead.map((d) => d.token.id).sort()[999];
  // A live row is kept only when its id sorts after the 1,000th dead one — exactly what a holder can steer.
  const liveAfterBar = async (mint: () => Promise<Minted>) => {
    for (;;) {
      const m = await mint();
      if (m.token.id > bar) return m;
      await kill(m, m.token.kind === "oauth_refresh");
    }
  };
  const access = await liveAfterBar(() => mintToken({ kind: "oauth_access", ...grant, ttlMs: ACCESS_TOKEN_MS }));
  const refresh = await liveAfterBar(() => mintToken({ kind: "oauth_refresh", ...grant, ttlMs: REFRESH_TOKEN_MS }));
  const apiKey = await liveAfterBar(() => mintToken({ kind: "api", name: "CI key", userId: user.id, scopes: ["write"] }));

  // The precondition, checked: the old capped queries cannot see any of the live rows.
  const firstFamily = new Set((await docs.query(TOKENS, { where: [["family", "==", family]], limit: 1000 })).map((r) => r.id));
  const firstOfUser = new Set((await docs.query(TOKENS, { where: [["userId", "==", user.id]], limit: 1000 })).map((r) => r.id));
  assert.ok(!firstFamily.has(access.token.id) && !firstFamily.has(refresh.token.id), "setup: live pair sorts past the first 1,000 rows of its family");
  assert.ok(!firstOfUser.has(apiKey.token.id), "setup: the API key sorts past the first 1,000 rows of its person");

  const person = signPrincipal({ kind: "user", userId: user.id, name: user.name, email: user.email, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
  return { user, client: reg.client, family, access, refresh, apiKey, dead, person };
}

const refreshWith = (raw: string, clientId: string) => oauth.grantToken({ grant_type: "refresh_token", refresh_token: raw, client_id: clientId });

test("a freshly minted token carries an explicit revokedAt: null, so 'live only' queries find it", async () => {
  const docs = await getDocStore();
  const m = await mintToken({ kind: "api", name: "x", userId: null, scopes: ["read"] });
  const stored = await docs.get<Record<string, unknown>>(TOKENS, m.token.id);
  assert.ok(stored && Object.hasOwn(stored, "revokedAt") && stored.revokedAt === null);
  const live = await docs.query(TOKENS, { where: [["tid", "==", m.token.tid], ["revokedAt", "==", null]] });
  assert.equal(live.length, 1);
});

test("Disconnect ends the live grant even behind 1,100 dead rows", async () => {
  const g = await bloatedGrant("disconnect");
  const revoked = await oauth.disconnectClient(g.client.id, g.user.id);
  assert.ok(revoked >= 2, `revoked ${revoked}`);
  evictAllCredentials();
  assert.equal(await principalForToken(g.access.raw), null, "the live access token stopped working");
  assert.equal((await refreshWith(g.refresh.raw, g.client.id)).status, 400, "the live refresh token stopped working");
  assert.ok(await principalForToken(g.apiKey.raw), "an unrelated API key of the same person is untouched");
});

test("Disconnect for one person leaves another person's grant with the same app alone", async () => {
  const g = await bloatedGrant("two-people");
  const other = (await createUser({ email: "other-person@example.com", name: "Other", role: "member", passwordHash: null }))!;
  const theirs = await mintToken({ kind: "oauth_access", name: "App", userId: other.id, scopes: ["read"], clientId: g.client.id, family: "fam_other", ttlMs: ACCESS_TOKEN_MS });
  await oauth.disconnectClient(g.client.id, g.user.id);
  evictAllCredentials();
  assert.equal(await principalForToken(g.access.raw), null);
  assert.ok(await principalForToken(theirs.raw), "the other person's token of the same app still works");
});

test("revoking the access token in Access ends the grant, including the token that was clicked", async () => {
  const g = await bloatedGrant("access-revoke");
  const res = await tokenRoute.DELETE(
    new Request(`https://phd.example.com/api/access/tokens/${g.access.token.tid}`, { method: "DELETE", headers: { [PRINCIPAL_HEADER]: g.person } }),
    { params: Promise.resolve({ tid: g.access.token.tid }) },
  );
  assert.equal(res.status, 200, await res.clone().text());
  evictAllCredentials();
  assert.equal(await principalForToken(g.access.raw), null);
  assert.equal((await refreshWith(g.refresh.raw, g.client.id)).status, 400);
});

test("presenting a used refresh token again ends the live pair (reuse detection)", async () => {
  const g = await bloatedGrant("reuse");
  const used = g.dead.find((d) => d.token.kind === "oauth_refresh")!;
  const r = await refreshWith(used.raw, g.client.id);
  assert.equal(r.status, 400);
  evictAllCredentials();
  assert.equal(await principalForToken(g.access.raw), null, "the live access token was revoked with its family");
  assert.equal((await refreshWith(g.refresh.raw, g.client.id)).status, 400, "and so was the live refresh token");
});

test("disabling a person revokes all of their live tokens, so re-enabling them brings none back", async () => {
  const g = await bloatedGrant("disable");
  await patchUser(g.user.id, { disabled: true });
  await revokeTokensWhere("userId", g.user.id); // what PATCH /api/access/users/{id} does
  await patchUser(g.user.id, { disabled: false });
  evictAllCredentials();
  assert.equal(await principalForToken(g.access.raw), null);
  assert.equal(await principalForToken(g.apiKey.raw), null);
  assert.equal((await refreshWith(g.refresh.raw, g.client.id)).status, 400);
});

test("the Access lists show live tokens and connected apps however many dead rows there are", async () => {
  const g = await bloatedGrant("listing");
  const mine = await listTokens({ userId: g.user.id });
  assert.ok(mine.some((t) => t.tid === g.apiKey.token.tid), "the person's API key is listed");
  assert.ok(mine.some((t) => t.tid === g.access.token.tid), "the app's live access token is listed");
  assert.ok((await listTokens({ all: true })).some((t) => t.tid === g.apiKey.token.tid), "and in the admin view");
  assert.ok((await oauth.listConnectedClients({ userId: g.user.id })).some((c) => c.clientId === g.client.id && c.tokens === 1));
  assert.ok((await oauth.listConnectedClients({ all: true })).some((c) => c.clientId === g.client.id));
});

test("refresh grants are throttled per grant; a throttled refresh token is not used up", async () => {
  const user = (await createUser({ email: "busy@example.com", name: "Busy", role: "owner", passwordHash: null }))!;
  const reg = await oauth.registerClient({ name: "Busy app", redirectUris: ["https://app.example/cb"], ip: null });
  assert.ok("client" in reg);
  const verifier = randomHex(32);
  const check = await oauth.readAuthorizeRequest({ client_id: reg.client.id, redirect_uri: "https://app.example/cb", response_type: "code", code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
  assert.ok(check.ok);
  const who = { kind: "user" as const, userId: user.id, name: user.name, email: user.email, role: "owner" as const, scopes: ["read", "write", "admin"] as ("read" | "write" | "admin")[], tokenId: null, deviceId: null };
  const code = new URL(await oauth.decideAuthorize(check.request, who, true)).searchParams.get("code")!;
  let pair = (await oauth.grantToken({ grant_type: "authorization_code", code, client_id: reg.client.id, redirect_uri: "https://app.example/cb", code_verifier: verifier })).body as Record<string, string>;

  let refreshes = 0;
  for (;;) {
    const res = await tokenEndpoint.POST(new Request("https://phd.example.com/api/oauth/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: reg.client.id }).toString(),
    }));
    if (res.status !== 200) {
      assert.equal(res.status, 429, await res.clone().text());
      assert.equal((await res.json()).error, "slow_down");
      assert.ok(Number(res.headers.get("retry-after")) > 0);
      break;
    }
    pair = await res.json();
    refreshes++;
    assert.ok(refreshes <= 30, "more than 30 refreshes of one grant in an hour were allowed");
  }
  assert.equal(refreshes, 30);
  const again = await refreshWith(pair.refresh_token, reg.client.id);
  assert.equal(again.status, 429, "still throttled — not 'already used', which would end the grant");
  evictAllCredentials();
  assert.ok(await principalForToken(pair.access_token), "the client's current access token keeps working meanwhile");
});
