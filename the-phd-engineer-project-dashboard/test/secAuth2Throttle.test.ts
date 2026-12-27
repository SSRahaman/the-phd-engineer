import "./quarterHour";
import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  Round two of the throttles.

  - A store error part-way through `reserveAttempts` gives back what it already took.
  - The per-ACCOUNT password ceiling stays, but its pause is soft and visible: the refusal says
    what still works and how long to wait, and the owner finds "sign-in paused for <email>" in the
    audit trail — once per window, however many refusals there were.
  - Per-address throttles count an IPv6 caller by its /64, not by each of its 2^64 addresses.
  - Approving OAuth consents is limited per person (each approval is a grant that lives 60 days).
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth2-throttle";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";
// Google is set up for this workspace, GitHub is not — the paused message names only what works.
process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client-id";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-client-value";
delete process.env.GITHUB_OAUTH_CLIENT_ID;
delete process.env.GITHUB_OAUTH_CLIENT_SECRET;

const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const consent = await import("../src/app/api/access/oauth/decision/route");
const { attempts, listAudit, reserveAttempts } = await import("../src/lib/auth/audit");
const { throttleAddress } = await import("../src/lib/auth/http");
const { registerClient } = await import("../src/lib/auth/oauthServer");
const { pkceChallenge, randomHex } = await import("../src/lib/auth/crypto");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getDocStore, resetStores } = await import("../src/lib/store");
after(() => resetStores());

const SITE = "https://phd.example.com";
const OWNER = { email: "owner@example.com", password: "the owner's long password" };

function post(path: string, ip: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(SITE + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": ip, ...headers },
    body: JSON.stringify(body),
  });
}
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});
const settle = () => new Promise((r) => setTimeout(r, 50)); // audit() records in the background

test("a store error on the 2nd key gives back the 1st key's reservation, then the error is thrown", async () => {
  const docs = await getDocStore();
  const original = docs.increment;
  let bumps = 0;
  docs.increment = async function (this: typeof docs, coll: string, id: string, field: string, by?: number) {
    if (coll === "rateLimits" && by === 1 && ++bumps === 2) throw new Error("simulated store outage");
    return original.call(this, coll, id, field, by);
  };
  try {
    await assert.rejects(reserveAttempts(900, [["a2-first", 5], ["a2-second", 5], ["a2-third", 5]]), /simulated store outage/);
  } finally {
    docs.increment = original;
  }
  assert.equal(await attempts("a2-first", 900), 0, "the attempt already taken is given back");
  assert.equal(await attempts("a2-third", 900), 0, "keys after the failure are never touched");

  // And a refusal says which limit it was.
  const one = await reserveAttempts(900, [["a2-refuse-ip", 5], ["a2-refuse-acct", 0]]);
  assert.equal(one.granted, false);
  assert.equal(one.refusedBy, "a2-refuse-acct");
});

test("setup", async () => {
  const r = await setup.POST(post("/api/auth/setup", "10.0.0.1", { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", ...OWNER }));
  assert.equal(r.status, 200, await r.clone().text());
});

test("the account-wide pause tells the person what still works and how long to wait, and the owner sees it once", async () => {
  // 4 addresses × 8 wrong passwords = 32 guesses, each address within its own limit.
  const statuses: number[] = [];
  for (let a = 0; a < 4; a++) {
    const rs = await Promise.all(Array.from({ length: 8 }, () => login.POST(post("/api/auth/login", `192.0.2.${a + 1}`, { email: OWNER.email, password: "wrong password!!" }))));
    statuses.push(...rs.map((r) => r.status));
  }
  assert.deepEqual(tally(statuses), { 401: 30, 429: 2 }, "the ceiling of 30 per account is kept");

  // The owner, on a browser without the marker, with the RIGHT password: still paused — but told why and what to do.
  const r = await login.POST(post("/api/auth/login", "192.0.2.200", OWNER));
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
  const body = await r.json() as { error: string; code: string };
  assert.equal(body.code, "sign_in_paused");
  assert.match(body.error, /paused/);
  assert.match(body.error, /browser you have used for this account before/);
  assert.match(body.error, /with Google/, "a provider that is set up is offered");
  assert.doesNotMatch(body.error, /GitHub/, "one that is not set up is not");
  assert.match(body.error, /try again in \d+ min/);

  // A few more refusals in the same window …
  for (let i = 0; i < 3; i++) assert.equal((await login.POST(post("/api/auth/login", `192.0.2.${210 + i}`, OWNER))).status, 429);
  await settle();
  const paused = (await listAudit(500)).filter((e) => e.event === "login.paused");
  assert.equal(paused.length, 1, `recorded once per window, not once per refusal: ${JSON.stringify(paused)}`);
  assert.match(paused[0].detail ?? "", /^sign-in paused for owner@example\.com/);
  assert.ok(paused[0].userId, "linked to the person, so it shows against them");
});

test("the pause reads the same for an address that has no account (it says nothing about who is registered)", async () => {
  const messages: string[] = [];
  for (let a = 0; a < 4; a++) {
    await Promise.all(Array.from({ length: 8 }, () => login.POST(post("/api/auth/login", `192.0.2.${50 + a}`, { email: "nobody@example.com", password: "wrong password!!" }))));
  }
  for (const email of ["nobody@example.com", OWNER.email]) {
    const r = await login.POST(post("/api/auth/login", "192.0.2.99", { email, password: "anything at all" }));
    assert.equal(r.status, 429);
    messages.push(((await r.json()) as { error: string }).error.replace(/\d+/g, "N"));
  }
  assert.equal(messages[0], messages[1]);
});

test("a per-address limit still answers with the plain throttle message", async () => {
  const rs = await Promise.all(Array.from({ length: 9 }, () => login.POST(post("/api/auth/login", "198.51.100.77", { email: "someone@example.com", password: "wrong password!!" }))));
  const refused = rs.filter((r) => r.status === 429);
  assert.equal(refused.length, 1);
  const body = await refused[0].json() as { error: string; code: string };
  assert.equal(body.code, "throttled");
  assert.match(body.error, /^Too many failed sign-ins — try again in \d+ min$/);
});

test("IPv6: the per-address throttles count a /64 as one address", async () => {
  assert.equal(throttleAddress("2001:db8:a:b:1:2:3:4"), "2001:db8:a:b::/64");
  assert.equal(throttleAddress("2001:DB8:A:B::ffff"), "2001:db8:a:b::/64");
  assert.equal(throttleAddress("[2001:db8:a:b::1]"), "2001:db8:a:b::/64");
  assert.equal(throttleAddress("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(throttleAddress("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(throttleAddress("::ffff:192.0.2.1"), "192.0.2.1", "an IPv4-mapped address is that IPv4 address");
  assert.equal(throttleAddress("198.51.100.1"), "198.51.100.1");
  assert.equal(throttleAddress(null), "?");
  assert.notEqual(throttleAddress("2001:db8:a:b::1"), throttleAddress("2001:db8:a:c::1"));

  // Nine guesses at one account from nine addresses of ONE /64: the 9th meets the limit of 8 per email+address.
  const statuses: number[] = [];
  for (let i = 1; i <= 9; i++) {
    const r = await login.POST(post("/api/auth/login", `2001:db8:a:b::${i.toString(16)}`, { email: "v6target@example.com", password: "wrong password!!" }));
    statuses.push(r.status);
  }
  assert.deepEqual(tally(statuses), { 401: 8, 429: 1 });
});

test("OAuth consent: at most 20 approvals per person per hour; declines and invalid requests are not counted", async () => {
  const reg = await registerClient({ name: "App", redirectUris: ["http://localhost:4545/cb"], ip: null });
  assert.ok("client" in reg);
  const ask = (who: string, approve: boolean, extra: Record<string, string> = {}) => consent.POST(new Request(`${SITE}/api/access/oauth/decision`, {
    method: "POST",
    headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: who },
    body: JSON.stringify({
      client_id: reg.client.id, redirect_uri: "http://localhost:4545/cb", response_type: "code", code_challenge_method: "S256",
      code_challenge: pkceChallenge(randomHex(32)), state: "s", approve, ...extra,
    }),
  }));
  const person = (id: string) => signPrincipal({ kind: "user", userId: id, name: id, email: `${id}@example.com`, role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });

  const mallory = person("u_consent_flood");
  const burst = tally((await Promise.all(Array.from({ length: 25 }, () => ask(mallory, true)))).map((r) => r.status));
  assert.deepEqual(burst, { 200: 20, 429: 5 }, "a parallel burst cannot pass the limit");
  const over = await ask(mallory, true);
  assert.equal(over.status, 429);
  assert.match(((await over.json()) as { error: string }).error, /approved too many app connections/);

  const sam = person("u_consent_normal");
  for (let i = 0; i < 5; i++) assert.equal((await ask(sam, false)).status, 200, "a decline");
  for (let i = 0; i < 5; i++) assert.equal((await ask(sam, true, { client_id: "phdc_doesnotexist0" })).status, 400, "an invalid request");
  const approvals = tally((await Promise.all(Array.from({ length: 20 }, () => ask(sam, true)))).map((r) => r.status));
  assert.deepEqual(approvals, { 200: 20 }, "declines and invalid requests left the allowance whole");
});

test("audit lines written in the same millisecond are listed newest first, in the order they happened", async () => {
  const { audit } = await import("../src/lib/auth/audit");
  const realNow = Date.now;
  Date.now = () => 1_800_000_000_000;   // one instant for all five: their `at` is equal, only the id can order them
  try {
    for (let i = 1; i <= 5; i++) audit("test.same-ms", { detail: `line ${i}` });
  } finally {
    Date.now = realNow;
  }
  await settle();
  const lines = (await listAudit(500)).filter((e) => e.event === "test.same-ms").map((e) => e.detail);
  assert.deepEqual(lines, ["line 5", "line 4", "line 3", "line 2", "line 1"]);
});
