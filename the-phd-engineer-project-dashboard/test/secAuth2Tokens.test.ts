import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  Re-use detection holds when the two presentations RACE, and the owner's "everyone" listings
  read every live row.

  >>> WHY the race: the same refresh token (or authorization code) presented twice at the same
  moment — a thief's request racing the victim's. The atomic counter picks a winner and the loser
  revokes the family, but the loser's revocation could run before the winner had written its new
  pair, so that pair survived and theft detection failed (seen 20/20 on memory, 10/10 on the
  Firestore emulator).
  >>> WHY the listing: `?all=1` read the first 2,000 live rows in document-id order (the token's
  hash). A member with ~1,100 approved consents pushed other people's keys past the cap.

  Runs on the memory store, and on the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
*/

if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `a2t${Date.now().toString(36)}`;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_SECRET = "test-secret-for-sec-auth2-tokens";
process.env.PHD_AUTH = "required";

const oauth = await import("../src/lib/auth/oauthServer");
const { principalForToken } = await import("../src/lib/auth/authenticate");
const { REFRESH_TOKEN_MS, listTokens, mintToken } = await import("../src/lib/auth/tokens");
const { createUser } = await import("../src/lib/auth/users");
const { evictAllCredentials } = await import("../src/lib/auth/credentialCache");
const { pkceChallenge, randomHex } = await import("../src/lib/auth/crypto");
const { getDocStore, resetStores } = await import("../src/lib/store");
after(() => resetStores());

const REDIRECT = "http://localhost:4545/cb";
const TRIALS = Number(process.env.SEC_AUTH2_TRIALS || 10);

const owner = (await createUser({ email: "race@example.com", name: "Race", role: "owner", passwordHash: null }))!;
const who = { kind: "user" as const, userId: owner.id, name: "Race", email: owner.email, role: "owner" as const, scopes: ["read" as const, "write" as const, "admin" as const], tokenId: null, deviceId: null };
const reg = await oauth.registerClient({ name: "Race App", redirectUris: [REDIRECT], ip: null });
assert.ok("client" in reg);
const client = reg.client;

async function freshCode(): Promise<{ code: string; verifier: string }> {
  const verifier = randomHex(32);
  const redirect = await oauth.decideAuthorize({ clientId: client.id, clientName: client.name, redirectUri: REDIRECT, redirectHost: "localhost:4545", scope: ["read", "write"], state: "s", challenge: pkceChallenge(verifier), resource: null }, who, true);
  return { code: new URL(redirect).searchParams.get("code")!, verifier };
}
const redeem = (c: { code: string; verifier: string }) => oauth.grantToken({ grant_type: "authorization_code", code: c.code, client_id: client.id, redirect_uri: REDIRECT, code_verifier: c.verifier });

/** Does any access token handed out in `results` still work? */
async function anyStillWorks(results: Awaited<ReturnType<typeof oauth.grantToken>>[]): Promise<boolean> {
  evictAllCredentials();
  for (const r of results) {
    if (r.status !== 200) continue;
    if (await principalForToken((r.body as { access_token: string }).access_token)) return true;
  }
  return false;
}

test("the same refresh token presented twice at once: neither party keeps a working token", async () => {
  let survived = 0;
  for (let k = 0; k < TRIALS; k++) {
    const first = await redeem(await freshCode());
    assert.equal(first.status, 200);
    const rt = (first.body as { refresh_token: string }).refresh_token;
    const both = await Promise.all([0, 1].map(() => oauth.grantToken({ grant_type: "refresh_token", refresh_token: rt, client_id: client.id })));
    assert.ok(both.some((r) => r.status === 400), "one of the two is told the token was already used");
    if (await anyStillWorks(both)) survived++;
  }
  assert.equal(survived, 0, `a new pair survived re-use detection in ${survived}/${TRIALS} races`);
});

test("the same authorization code redeemed twice at once: neither party keeps a working token", async () => {
  let survived = 0;
  for (let k = 0; k < TRIALS; k++) {
    const c = await freshCode();
    const both = await Promise.all([redeem(c), redeem(c)]);
    assert.ok(both.some((r) => r.status === 400), "one of the two is told the code was already used");
    if (await anyStillWorks(both)) survived++;
  }
  assert.equal(survived, 0, `a pair survived the re-used code in ${survived}/${TRIALS} races`);
});

test("a refresh that is NOT raced still works (the re-check does not break rotation)", async () => {
  const first = await redeem(await freshCode());
  let rt = (first.body as { refresh_token: string }).refresh_token;
  for (let i = 0; i < 3; i++) {
    const r = await oauth.grantToken({ grant_type: "refresh_token", refresh_token: rt, client_id: client.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    evictAllCredentials();
    assert.ok(await principalForToken((r.body as { access_token: string }).access_token));
    rt = (r.body as { refresh_token: string }).refresh_token;
  }
});

test("the owner's ?all=1 listings read every live row: one member's 2,100 grants hide nobody else's token or app", async () => {
  const docs = await getDocStore();
  const flood = await oauth.registerClient({ name: "Flood", redirectUris: ["https://flood.example/cb"], ip: null });
  const quiet = await oauth.registerClient({ name: "Quiet", redirectUris: ["https://quiet.example/cb"], ip: null });
  assert.ok("client" in flood && "client" in quiet);
  // What 2,100 approved consents leave behind: one live refresh token each (access tokens expire within the hour).
  for (let i = 0; i < 2100; i += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, j) => mintToken({ kind: "oauth_refresh", name: "Flood", userId: "u_mallory", scopes: ["read"], clientId: flood.client.id, family: `fam_flood_${i + j}`, ttlMs: REFRESH_TOKEN_MS })));
  }
  const live = await docs.query<{ revokedAt: string | null }>("tokens", { where: [["revokedAt", "==", null]] });
  const threshold = live.map((r) => r.id).sort()[1999]; // the old capped query stopped here

  // The victim's key and app grant whose ids sort past that point (checked, not assumed).
  let key: Awaited<ReturnType<typeof mintToken>> | null = null;
  for (let i = 0; i < 400 && !key; i++) {
    const k = await mintToken({ kind: "api", name: `victim key ${i}`, userId: "u_victim", scopes: ["write"] });
    if (k.token.id > threshold) key = k;
  }
  assert.ok(key, "a key sorting past the 2,000th row was minted");
  let grant: Awaited<ReturnType<typeof mintToken>> | null = null;
  for (let i = 0; i < 400 && !grant; i++) {
    const g = await mintToken({ kind: "oauth_refresh", name: "Quiet", userId: "u_victim", scopes: ["read"], clientId: quiet.client.id, family: `fam_quiet_${i}`, ttlMs: REFRESH_TOKEN_MS });
    if (g.token.id > threshold) grant = g;
    else await docs.patch("tokens", g.token.id, { revokedAt: new Date().toISOString() }); // keep only the one that sorts late live
  }
  assert.ok(grant, "an app grant sorting past the 2,000th row was minted");

  const everyone = await listTokens({ all: true });
  assert.ok(everyone.some((t) => t.tid === key!.token.tid), "the victim's key is in the owner's view");
  const apps = await oauth.listConnectedClientsComplete({ all: true });
  assert.equal(apps.complete, true);
  const byId = new Map(apps.clients.map((c) => [c.clientId, c]));
  assert.ok(byId.has(quiet.client.id), "the victim's app is in the owner's view");
  assert.equal(byId.get(flood.client.id)?.tokens, 2100, "every live grant is counted, once");
});
