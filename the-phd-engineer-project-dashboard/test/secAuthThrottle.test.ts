import "./quarterHour";
import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  The guessing throttles hold under concurrency, and one account has a ceiling no matter how many
  addresses the guesses come from.

  >>> WHY through the route handlers: the old pattern was "read the counter → check the secret →
  count the failure". Every request that read the counter before the first failure was written
  passed the check, so a burst of parallel guesses got far more tries than the limit. That is a
  property of the HANDLER's order of operations, so it is the handler that is exercised here.
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-sec-auth-throttle";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";

const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const join = await import("../src/app/api/auth/join/route");
const providerStart = await import("../src/app/api/auth/[provider]/start/route");
const password = await import("../src/app/api/access/password/route");
const deviceLookup = await import("../src/app/api/access/device/route");
const deviceDecision = await import("../src/app/api/access/device/decision/route");
const deviceCode = await import("../src/app/api/oauth/device/code/route");
const register = await import("../src/app/api/oauth/register/route");
const { createInvite } = await import("../src/lib/auth/invites");
const { getUser } = await import("../src/lib/auth/users");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { resetStores } = await import("../src/lib/store");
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
const burst = async (n: number, one: (i: number) => Promise<Response>) => tally((await Promise.all(Array.from({ length: n }, (_, i) => one(i)))).map((r) => r.status));
const providerCtx = { params: Promise.resolve({ provider: "google" }) };

test("setup code and provider-claim start: a parallel burst of wrong codes gets at most the limit of 10 tries", async () => {
  const wrong = { setupCode: "WRONG-CODE", name: "M", email: "m@example.com", password: "long enough password" };
  const viaForm = await burst(25, () => setup.POST(post("/api/auth/setup", "203.0.113.10", wrong)));
  assert.equal(viaForm[400], 10, `setup form: ${JSON.stringify(viaForm)}`);
  assert.equal(viaForm[429], 15);

  const viaProvider = await burst(25, () => providerStart.POST(post("/api/auth/google/start", "203.0.113.11", { setupCode: "WRONG-CODE" }), providerCtx));
  assert.equal(viaProvider[400], 10, `provider start: ${JSON.stringify(viaProvider)}`);
  assert.equal(viaProvider[429], 15);
});

test("setup: claiming with the right code is not counted against the address", async () => {
  const r = await setup.POST(post("/api/auth/setup", "203.0.113.12", { setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", ...OWNER }));
  assert.equal(r.status, 200, await r.clone().text());
});

test("password sign-in: 30 parallel wrong passwords from one address — 8 are checked, the rest refused before scrypt", async () => {
  const r = await burst(30, () => login.POST(post("/api/auth/login", "198.51.100.1", { email: OWNER.email, password: "wrong password!!" })));
  assert.equal(r[401], 8, JSON.stringify(r));
  assert.equal(r[429], 22, JSON.stringify(r));
});

test("password sign-in: signing in successfully does not use up the allowance", async () => {
  for (let i = 0; i < 12; i++) {
    const r = await login.POST(post("/api/auth/login", "198.51.100.2", OWNER));
    assert.equal(r.status, 200, `sign-in ${i + 1}`);
  }
});

test("password sign-in: one account has a ceiling across addresses; a browser that signed in before is not locked out", async () => {
  const ok = await login.POST(post("/api/auth/login", "198.51.100.3", OWNER));
  assert.equal(ok.status, 200);
  const known = ok.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("phd_known="));
  assert.ok(known, "a successful password sign-in marks this browser as one that has signed in to the account");

  // 8 addresses × 8 tries = 64 guesses at the owner's password, each address within its own limit.
  const statuses: number[] = [];
  for (let a = 0; a < 8; a++) {
    const rs = await Promise.all(Array.from({ length: 8 }, () => login.POST(post("/api/auth/login", `192.0.2.${a + 1}`, { email: OWNER.email, password: "wrong password!!" }))));
    statuses.push(...rs.map((r) => r.status));
  }
  const t = tally(statuses);
  assert.ok((t[401] ?? 0) <= 30, `at most 30 guesses per account per window, whatever the addresses: ${JSON.stringify(t)}`);
  assert.ok((t[429] ?? 0) >= 34, JSON.stringify(t));

  const stranger = await login.POST(post("/api/auth/login", "192.0.2.200", OWNER));
  assert.equal(stranger.status, 429, "a browser that never signed in to this account waits for the window to end");
  const owner = await login.POST(post("/api/auth/login", "192.0.2.201", OWNER, { cookie: known }));
  assert.equal(owner.status, 200, "the owner's own browser still signs in during the attack");

  const forged = await login.POST(post("/api/auth/login", "192.0.2.202", OWNER, { cookie: "phd_known=forged.value" }));
  assert.equal(forged.status, 429, "a made-up marker is worth nothing");
});

test("invitation links: a parallel burst of wrong codes gets at most 20 tries (GET and POST)", async () => {
  const bad = "0".repeat(48);
  const looks = await burst(30, () => join.GET(new Request(`${SITE}/api/auth/join?code=${bad}`, { headers: { "x-forwarded-for": "198.51.100.20" } })));
  assert.equal(looks[404], 20, JSON.stringify(looks));
  const tries = await burst(30, () => join.POST(post("/api/auth/join", "198.51.100.21", { code: bad, name: "X", password: "long enough password" })));
  assert.equal(tries[400], 20, JSON.stringify(tries));

  const { code } = await createInvite("sam@example.com", "member", "Owner");
  const good = await join.GET(new Request(`${SITE}/api/auth/join?code=${code}`, { headers: { "x-forwarded-for": "198.51.100.22" } }));
  assert.equal(good.status, 200);
});

test("changing a password: a parallel burst of wrong current passwords gets at most 8 tries", async () => {
  const owner = (await getUser(`u_${(await import("node:crypto")).createHash("sha256").update(OWNER.email).digest("hex").slice(0, 20)}`))!;
  const who = signPrincipal({ kind: "user", userId: owner.id, name: owner.name, email: owner.email, role: "owner", scopes: ["read", "write", "admin"], tokenId: null, deviceId: null });
  const put = () => password.PUT(new Request(`${SITE}/api/access/password`, {
    method: "PUT",
    headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: who },
    body: JSON.stringify({ current: "not my password", next: "a brand new long password" }),
  }));
  const r = await burst(20, put);
  assert.equal(r[403], 8, JSON.stringify(r));
  assert.equal(r[429], 12, JSON.stringify(r));
});

test("device codes typed at /activate: a parallel burst of wrong codes gets at most 10 tries", async () => {
  const who = signPrincipal({ kind: "user", userId: "u_someone", name: "Someone", email: "someone@example.com", role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
  const look = await burst(20, () => deviceLookup.GET(new Request(`${SITE}/api/access/device?code=BBBB-BBBB`, { headers: { [PRINCIPAL_HEADER]: who } })));
  assert.equal(look[404], 10, JSON.stringify(look));
  assert.equal(look[429], 10, JSON.stringify(look));
  const who2 = signPrincipal({ kind: "user", userId: "u_other", name: "Other", email: "other@example.com", role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
  const decide = await burst(20, () => deviceDecision.POST(new Request(`${SITE}/api/access/device/decision`, {
    method: "POST", headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: who2 }, body: JSON.stringify({ user_code: "BBBB-BBBB", approve: true }),
  })));
  assert.equal(decide[404], 10, JSON.stringify(decide));
});

test("open OAuth endpoints: device-flow starts and client registrations hold their hourly limit under a burst", async () => {
  const starts = await burst(40, () => deviceCode.POST(new Request(`${SITE}/api/oauth/device/code`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.30" }, body: "client_name=phd&scope=read+write",
  })));
  assert.equal(starts[200], 30, JSON.stringify(starts));
  const regs = await burst(40, () => register.POST(new Request(`${SITE}/api/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.31" }, body: JSON.stringify({ client_name: "x", redirect_uris: ["http://localhost:1/cb"] }),
  })));
  assert.equal(regs[201], 30, JSON.stringify(regs));
});
