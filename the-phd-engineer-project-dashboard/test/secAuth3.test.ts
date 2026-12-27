import "./quarterHour";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

/*
  Round three of the sign-in and token fixes: what the Access lists COST, what one person may
  create, and the account-wide password pause.

  - Token listings read every live row. They walked `tid` order, which needs composite indexes
    nobody declared — so in production every page fell back to reading ALL the equality matches
    (15,001 keys → 241,016 reads). Now: pages in document-id order (`afterId`), N reads for N rows,
    no composite index.
  - The Sessions list sorts by expiry, which needs the composite index (userId, expiresAt desc);
    it was not declared, so every load read all of a person's sessions.
  - API keys had no limit at all: 20 new per person per hour, 100 working at once.
  - The account-wide password pause could be held for good from 4 addresses. A network where the
    person is signed in right now now has its own bucket, like a browser with the known marker.

  >>> HOW "production" is simulated on the Firestore emulator (which never asks for an index): a
  query that needs a composite index NOT declared in store/firestore/indexes.ts is refused with
  status 9, exactly as Firestore does, and the adapter falls back as it would in production.
  Billed reads are counted at the Firestore SDK (`Query.get`). On the memory store the documents
  each query hands back are counted, and every query is checked against the declared indexes.

  Runs on the memory store, and on the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
*/

const FIRESTORE = !!process.env.FIRESTORE_EMULATOR_HOST;
const PREFIX = `a3${Date.now().toString(36)}`;
if (FIRESTORE) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = PREFIX;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_SECRET = "test-secret-for-sec-auth3";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GITHUB_OAUTH_CLIENT_ID;

const { effectiveOrder } = await import("../src/lib/store/docs");
type DocQuery = import("../src/lib/store/docs").DocQuery;
const { firestoreIndexes } = await import("../src/lib/store/firestore/indexes");
const { listLiveTokens, mintToken, usableApiKeys } = await import("../src/lib/auth/tokens");
const { listConnectedClientsComplete } = await import("../src/lib/auth/oauthServer");
const { listSessions, signedInFrom } = await import("../src/lib/auth/sessions");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { findUserByEmail } = await import("../src/lib/auth/users");
const tokensRoute = await import("../src/app/api/access/tokens/route");
const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const { getDocStore, resetStores } = await import("../src/lib/store");
const { setMany } = await import("../src/lib/store/docs");
after(() => resetStores());

const SITE = "https://phd.example.com";
const TOKENS = "tokens", SESSIONS = "sessions";
const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});

/* ── the production stand-in: which queries need an index nobody declared ─────────────────── */

const declared = firestoreIndexes(PREFIX).indexes;
/** Mirrors the Firestore adapter: equality filters + a sort on another field (or id descending) need a composite index. */
function undeclaredIndex(coll: string, q: DocQuery): string | null {
  const eq = [...new Set((q.where ?? []).filter(([, op]) => op === "==").map(([f]) => f))];
  const order = effectiveOrder(q);
  const sorted = order && !eq.includes(order[0]) ? order : order?.[1] === "desc" ? ["__name__", "desc"] as const : null;
  if (!eq.length || !sorted) return null; // equality only (id order), or one field alone: single-field indexes serve it
  const group = `${PREFIX}_x_${coll.split("/")[0]}`;
  const ok = declared.some((i) => i.collectionGroup === group && i.fields.length === eq.length + 1
    && i.fields.slice(0, -1).every((f) => eq.includes(f.fieldPath) && f.order === "ASCENDING")
    && i.fields[i.fields.length - 1].fieldPath === sorted[0]
    && i.fields[i.fields.length - 1].order === (sorted[1] === "asc" ? "ASCENDING" : "DESCENDING"));
  return ok ? null : `${group} (${eq.join(", ")}, ${sorted.join(" ")})`;
}

const seen: Array<{ coll: string; q: DocQuery }> = [];
let returned = 0, billed = 0;
{
  if (FIRESTORE) {
    const { FirestoreDocStore } = await import("../src/lib/store/firestore/docs");
    const { Query } = await import("@google-cloud/firestore");
    const origGet = Query.prototype.get;
    Query.prototype.get = async function (this: import("@google-cloud/firestore").Query) {
      const snap = await origGet.call(this);
      billed += snap.size;
      return snap;
    } as typeof origGet;
    await getDocStore();
    const refuse = (coll: string, q: DocQuery) => undeclaredIndex(coll, q)
      ? Object.assign(new Error("9 FAILED_PRECONDITION: The query requires an index."), { code: 9 }) : null;
    (globalThis as unknown as { __phdStores: { docs: Promise<unknown> } }).__phdStores.docs = Promise.resolve(new FirestoreDocStore({ failNativeQuery: refuse }));
  }
  const docs = await getDocStore();
  const query = docs.query.bind(docs);
  docs.query = (async (coll: string, q?: DocQuery) => {
    seen.push({ coll, q: q ?? {} });
    const rows = await query(coll, q);
    returned += rows.length;
    return rows;
  }) as typeof docs.query;
}
/** Documents read since the last reset: billed by Firestore, or handed back by the memory store. */
const reads = () => (FIRESTORE ? billed : returned);
const resetCount = () => { returned = 0; billed = 0; seen.length = 0; };

/* ── cost ─────────────────────────────────────────────────────────────────────────────────── */

test("an Access listing of N live tokens reads N documents, with no index that is not declared", async () => {
  const docs = await getDocStore();
  const N = 2500;
  for (let i = 0; i < N; i += 100) {
    await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, j) => mintToken({ kind: "api", name: `flood ${i + j}`, userId: "u_flood", scopes: ["read"] })));
  }
  const victim = await mintToken({ kind: "api", name: "victim", userId: "u_victim", scopes: ["read"] });
  const live = (await docs.query(TOKENS, { where: [["revokedAt", "==", null]] })).length;

  resetCount();
  const everyone = await listLiveTokens({ all: true });
  assert.equal(everyone.complete, true);
  assert.equal(everyone.tokens.length, live, "every live token is listed");
  assert.ok(everyone.tokens.some((t) => t.tid === victim.token.tid), "including the one minted last");
  assert.ok(reads() <= live, `the owner's view read ${reads()} documents for ${live} live tokens (was 1,000 + N; up to N²/1,000 without the indexes)`);
  assert.deepEqual(seen.map((s) => undeclaredIndex(s.coll, s.q)).filter(Boolean), [], "no query needs an index that is not declared");

  resetCount();
  const own = await listLiveTokens({ userId: "u_flood" });
  assert.equal(own.tokens.length, N);
  assert.ok(reads() <= N, `a member's own view read ${reads()} documents for ${N} tokens`);
  assert.deepEqual(seen.map((s) => undeclaredIndex(s.coll, s.q)).filter(Boolean), []);
});

test("the Sessions list, the apps list and the key count need no index that is not declared, and the Sessions list reads at most a page", async () => {
  const docs = await getDocStore();
  const now = Date.now();
  // 600 sessions of one person: 300 expired, 300 live — someone who has the password decides how many there are.
  await setMany(docs, SESSIONS, Array.from({ length: 600 }, (_, i) => ({ id: hex(`s3-${i}`), data: {
    sid: `ses_${i}`, userId: "u_sess", createdAt: new Date(now - 1000).toISOString(), lastSeenAt: new Date(now - i * 1000).toISOString(),
    expiresAt: new Date(i < 300 ? now - 1000 : now + 86_400_000 - i * 1000).toISOString(), expireAt: new Date(now + 86_400_000).toISOString(), userAgent: null, ip: null,
  } })));

  resetCount();
  const rows = await listSessions("u_sess", 201);
  assert.equal(rows.length, 201);
  assert.ok(rows.every((r) => r.expiresAt > new Date().toISOString()), "live sessions only");
  assert.deepEqual(seen.map((s) => undeclaredIndex(s.coll, s.q)).filter(Boolean), [], "the Sessions list's index is declared (deploy creates it)");
  assert.ok(reads() <= 201, `the Sessions list read ${reads()} documents (600 without its index)`);

  resetCount();
  await listConnectedClientsComplete({ all: true });
  await listConnectedClientsComplete({ userId: "u_flood" });
  await usableApiKeys("u_flood");
  await signedInFrom("u_sess", "192.0.2.1");
  assert.deepEqual(seen.map((s) => undeclaredIndex(s.coll, s.q)).filter(Boolean), []);
});

/* ── API keys: bounded per person ─────────────────────────────────────────────────────────── */

const as = (id: string) => signPrincipal({ kind: "user", userId: id, name: id, email: `${id}@example.com`, role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
const createKey = (who: string, body: unknown) => tokensRoute.POST(new Request(`${SITE}/api/access/tokens`, {
  method: "POST", headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: who }, body: JSON.stringify(body),
}));

test("API keys: at most 20 new per person per hour, even in a parallel burst; a refused request is not counted", async () => {
  const mallory = as("u_keyflood");
  for (let i = 0; i < 3; i++) assert.equal((await createKey(mallory, { name: "" })).status, 400, "no name");
  for (let i = 0; i < 2; i++) assert.equal((await createKey(mallory, { name: "x", scope: "admin" })).status, 403, "more than the person holds");
  const burst = tally((await Promise.all(Array.from({ length: 25 }, (_, i) => createKey(mallory, { name: `k${i}` })))).map((r) => r.status));
  assert.deepEqual(burst, { 201: 20, 429: 5 });
  const over = await createKey(mallory, { name: "one more" });
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  assert.match(((await over.json()) as { error: string }).error, /^You have tried to create too many API tokens in the last hour — try again in \d+ min$/);
  assert.equal(await usableApiKeys("u_keyflood"), 20);

  // Someone else is not affected.
  assert.equal((await createKey(as("u_keyother"), { name: "mine" })).status, 201);
});

test("API keys: at most 100 that work at once; expired and revoked ones do not count", async () => {
  const docs = await getDocStore();
  const userId = "u_keycap";
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => mintToken({ kind: "api", name: `key ${i + j}`, userId, scopes: ["read"] })));
  await mintToken({ kind: "api", name: "expired", userId, scopes: ["read"], ttlMs: 1 });
  const revoked = await mintToken({ kind: "api", name: "revoked", userId, scopes: ["read"] });
  await docs.patch(TOKENS, revoked.token.id, { revokedAt: new Date().toISOString() });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await usableApiKeys(userId), 100, "the expired and the revoked key are not counted");

  const full = await createKey(as(userId), { name: "the 101st" });
  assert.equal(full.status, 409);
  assert.match(((await full.json()) as { error: string }).error, /^You already have 100 API tokens\. Revoke the ones you no longer use, then create this one\.$/);

  const one = (await listLiveTokens({ userId })).tokens.find((t) => t.kind === "api")!;
  await docs.patch(TOKENS, one.id, { revokedAt: new Date().toISOString() });
  assert.equal((await createKey(as(userId), { name: "after revoking one" })).status, 201);
});

/* ── the account-wide password pause ──────────────────────────────────────────────────────── */

const OWNER = { email: "owner3@example.com", password: "the owner's long password" };
const signIn = (ip: string, body: unknown) => login.POST(new Request(`${SITE}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": ip }, body: JSON.stringify(body),
}));

test("the password pause does not hold on a network where the person is signed in right now", async () => {
  // The owner claims the workspace from the office (10.3.0.1) and signs in once from home over IPv6.
  const claim = await setup.POST(new Request(`${SITE}/api/auth/setup`, {
    method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.3.0.1" },
    body: JSON.stringify({ setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", ...OWNER }),
  }));
  assert.equal(claim.status, 200, await claim.clone().text());
  assert.equal((await signIn("2001:db8:7:7::1", OWNER)).status, 200);
  const docs = await getDocStore();
  const owner = (await findUserByEmail(OWNER.email))!;
  assert.ok(owner);
  // A session from before sessions recorded their network (no `net`), and an expired one.
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  await docs.set(SESSIONS, hex("old-session"), { sid: "ses_oldone", userId: owner.id, createdAt: at(-86_400_000), lastSeenAt: at(-3_600_000), expiresAt: at(86_400_000), expireAt: at(86_400_000), userAgent: null, ip: "203.0.113.9" });
  await docs.set(SESSIONS, hex("dead-session"), { sid: "ses_deadone", userId: owner.id, createdAt: at(-90 * 86_400_000), lastSeenAt: at(-40 * 86_400_000), expiresAt: at(-1000), expireAt: at(86_400_000), userAgent: null, ip: "192.0.2.150", net: "192.0.2.150" });

  // A stranger fails on purpose from 4 addresses: 32 wrong passwords, the ceiling of 30 holds.
  const statuses: number[] = [];
  for (let a = 0; a < 4; a++) {
    const rs = await Promise.all(Array.from({ length: 8 }, () => signIn(`198.51.100.${a + 1}`, { email: OWNER.email, password: "wrong password!!" })));
    statuses.push(...rs.map((r) => r.status));
  }
  assert.deepEqual(tally(statuses), { 401: 30, 429: 2 });

  // A browser without the marker, on a network with no live session: paused, and told what works.
  const away = await signIn("198.51.100.200", OWNER);
  assert.equal(away.status, 429);
  const body = await away.json() as { error: string; code: string };
  assert.equal(body.code, "sign_in_paused");
  assert.match(body.error, /from a network where you signed in on another device that is still signed in/);
  assert.equal((await signIn("192.0.2.150", OWNER)).status, 429, "an expired session does not make a network familiar");

  // A browser without the marker on the office network (a live session from setup): signs in.
  assert.equal((await signIn("10.3.0.1", OWNER)).status, 200, "the office network, IPv4");
  assert.equal((await signIn("2001:db8:7:7::99", OWNER)).status, 200, "another address of the home /64");
  assert.equal((await signIn("203.0.113.9", OWNER)).status, 200, "a session made before networks were recorded");

  // A guesser on the owner's network gets that network's own small bucket, nothing more.
  const local: number[] = [];
  for (let i = 0; i < 9; i++) local.push((await signIn("10.3.0.1", { email: OWNER.email, password: "wrong password!!" })).status);
  assert.deepEqual(tally(local), { 401: 8, 429: 1 }, "8 per email and address, as everywhere");
  const more = await signIn("10.3.0.1", { email: OWNER.email, password: "wrong password!!" });
  assert.equal(((await more.json()) as { code: string }).code, "throttled");
  // … and the account-wide count did not move: the pause still holds elsewhere.
  assert.equal((await signIn("198.51.100.201", OWNER)).status, 429);
});
