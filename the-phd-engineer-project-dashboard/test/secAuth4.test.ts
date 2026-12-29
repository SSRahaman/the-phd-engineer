import "./quarterHour";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Round four of the sign-in and token fixes.

  - During a password pause, a registered email made the login route look up that person's
    sessions and an unregistered one did not. A refused request costs nothing, so the difference
    could be timed as often as one liked: it told who has an account. Now both do the same work.
  - `signedInFrom` read 10 rows per field in document-id order: 10 expired sessions from one
    network hid a live one. It pages on now. Its message says "a network where you signed in".
  - Device approvals gave their reservation back on success, so one member with a few addresses
    could mint device tokens by the hundred. Now 20 approvals an hour and 100 working device
    tokens per person.
  - A 409 at 100 API keys gave its slot back, so it could be repeated without limit.
  - Client registration counted IPv6 per full address; now per /64.
  - The self-check probes the Sessions list's index; the Access lists say when they are cut short;
    the Devices page tells each row whose device it is.

  Runs on the memory store, and on the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
*/

const FIRESTORE = !!process.env.FIRESTORE_EMULATOR_HOST;
const PREFIX = `a4${Date.now().toString(36)}`;
const DATA = mkdtempSync(path.join(tmpdir(), "phd-a4-"));
if (FIRESTORE) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = PREFIX;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = DATA;
delete process.env.PHD_GCS_BUCKET;
process.env.PHD_SECRET = "test-secret-for-sec-auth4";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
process.env.PHD_SETUP_CODE = "AAAA-BBBB-CCCC-DDDD";
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GITHUB_OAUTH_CLIENT_ID;

type DocQuery = import("../src/lib/store/docs").DocQuery;
const { getDocStore, resetStores } = await import("../src/lib/store");
const { signedInFrom } = await import("../src/lib/auth/sessions");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { createUser } = await import("../src/lib/auth/users");
const { listLiveTokens, mintToken, revokeToken } = await import("../src/lib/auth/tokens");
const login = await import("../src/app/api/auth/login/route");
const setup = await import("../src/app/api/auth/setup/route");
const tokensRoute = await import("../src/app/api/access/tokens/route");
const deviceCode = await import("../src/app/api/oauth/device/code/route");
const decision = await import("../src/app/api/access/device/decision/route");
const tokenRoute = await import("../src/app/api/oauth/token/route");
const register = await import("../src/app/api/oauth/register/route");
after(() => { resetStores(); rmSync(DATA, { recursive: true, force: true }); });

const SITE = "https://phd.example.com";
const SESSIONS = "sessions";
const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});

/* ── the store, instrumented ──────────────────────────────────────────────────────────────── */

/** On the emulator: refuse the Sessions list's query as Firestore does before its index exists, while `refuseSessionsIndex` is on. */
let refuseSessionsIndex = false;
if (FIRESTORE) {
  const { FirestoreDocStore } = await import("../src/lib/store/firestore/docs");
  await getDocStore();
  const refuse = (coll: string, q: DocQuery) => refuseSessionsIndex && coll === SESSIONS && q.orderBy?.[0] === "expiresAt"
    ? Object.assign(new Error("9 FAILED_PRECONDITION: The query requires an index."), { code: 9 }) : null;
  (globalThis as unknown as { __phdStores: { docs: Promise<unknown> } }).__phdStores.docs = Promise.resolve(new FirestoreDocStore({ failNativeQuery: refuse }));
}
/** Every store call while `recording`, as "<method>:<collection>". */
let recording: string[] | null = null;
const queried: Array<{ coll: string; q: DocQuery; rows: number }> = [];
{
  const docs = await getDocStore();
  for (const method of ["get", "set", "create", "patch", "delete", "increment"] as const) {
    const orig = (docs[method] as (...a: unknown[]) => Promise<unknown>).bind(docs);
    (docs as unknown as Record<string, unknown>)[method] = async (coll: string, ...rest: unknown[]) => {
      recording?.push(`${method}:${coll.split("/")[0]}`);
      return orig(coll, ...rest);
    };
  }
  const query = docs.query.bind(docs);
  docs.query = (async (coll: string, q?: DocQuery) => {
    recording?.push(`query:${coll.split("/")[0]}`);
    const rows = await query(coll, q);
    queried.push({ coll, q: q ?? {}, rows: rows.length });
    return rows;
  }) as typeof docs.query;
}

/* ── the password pause: the same work for every email ────────────────────────────────────── */

const OWNER = { email: "owner4@example.com", password: "the owner's long password" };
const GHOST = "nobody4@example.com";
const signIn = (ip: string, body: unknown) => login.POST(new Request(`${SITE}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": ip }, body: JSON.stringify(body),
}));

test("during a password pause, a registered and an unregistered email do the same lookups and get the same words", async () => {
  const claim = await setup.POST(new Request(`${SITE}/api/auth/setup`, {
    method: "POST", headers: { "content-type": "application/json", origin: SITE, "x-forwarded-for": "10.4.0.1" },
    body: JSON.stringify({ setupCode: "AAAA-BBBB-CCCC-DDDD", name: "Owner", ...OWNER }),
  }));
  assert.equal(claim.status, 200, await claim.clone().text());
  // A stranger pauses both emails: 32 wrong passwords each, from 4 addresses each.
  for (const [email, base] of [[OWNER.email, 1], [GHOST, 11]] as const) {
    for (let a = 0; a < 4; a++) {
      await Promise.all(Array.from({ length: 8 }, () => signIn(`198.51.100.${base + a}`, { email, password: "wrong password!!" })));
    }
  }
  const probe = async (email: string) => {
    recording = [];
    const r = await signIn("203.0.113.77", { email, password: "wrong password!!" });
    const work = recording.sort();
    recording = null;
    const body = await r.json() as { code: string; error: string };
    return { status: r.status, code: body.code, error: body.error, work };
  };
  // Once unrecorded: the first refusal of a window writes the audit event, after the response.
  await probe(OWNER.email);
  await probe(GHOST);
  await new Promise((r) => setTimeout(r, 100));
  for (let round = 0; round < 3; round++) {
    const reg = await probe(OWNER.email);
    const ghost = await probe(GHOST);
    assert.equal(reg.status, 429);
    assert.equal(reg.code, "sign_in_paused");
    assert.equal(ghost.code, "sign_in_paused");
    assert.equal(reg.error, ghost.error, "the same words");
    assert.match(reg.error, /from a network where you signed in on another device that is still signed in/);
    assert.deepEqual(reg.work, ghost.work, "the same store calls, so the timing cannot tell them apart");
    assert.equal(reg.work.filter((w) => w === "query:sessions").length, 2, "both look up the sessions of that email's id");
  }
});

/* ── signedInFrom: expired rows do not hide a live one ────────────────────────────────────── */

test("signedInFrom finds a live session behind 60 expired ones from the same network, and costs 2 empty queries elsewhere", async () => {
  const docs = await getDocStore();
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const uid = "u_page4";
  // ids chosen so the expired ones come first in document-id order
  await Promise.all(Array.from({ length: 60 }, (_, i) => docs.set(SESSIONS, `0000${String(i).padStart(2, "0")}${hex(`x${i}`).slice(6)}`, {
    sid: `ses_d${i}`, userId: uid, createdAt: at(-40 * 86_400_000), lastSeenAt: at(-31 * 86_400_000), expiresAt: at(-3_600_000), expireAt: at(-3_600_000), userAgent: null, ip: "192.0.2.44", net: "192.0.2.44",
  })));
  assert.equal(await signedInFrom(uid, "192.0.2.44"), false, "only expired sessions: not familiar");
  await docs.set(SESSIONS, `ffff${hex("live4").slice(4)}`, {
    sid: "ses_live4", userId: uid, createdAt: at(-1000), lastSeenAt: at(-1000), expiresAt: at(86_400_000), expireAt: at(86_400_000), userAgent: null, ip: "192.0.2.44", net: "192.0.2.44",
  });
  assert.equal(await signedInFrom(uid, "192.0.2.44"), true, "a live session from 192.0.2.44 exists");

  queried.length = 0;
  assert.equal(await signedInFrom(uid, "198.18.0.9"), false);
  assert.deepEqual(queried.map((q) => q.rows), [0, 0], "an address with no session: two empty queries");
  assert.ok(queried.every((q) => !q.q.orderBy && (q.q.where ?? []).every(([, op]) => op === "==")), "equality only: no composite index");
});

/* ── device approvals: bounded per person ─────────────────────────────────────────────────── */

async function member(name: string): Promise<{ id: string; header: string }> {
  const u = (await createUser({ email: `${name}@example.com`, name, role: "member" }))!;
  const header = signPrincipal({ kind: "user", userId: u.id, name, email: u.email, role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
  return { id: u.id, header };
}
const startCode = async (ip: string) => {
  const r = await deviceCode.POST(new Request(`${SITE}/api/oauth/device/code`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip }, body: "client_name=phd&scope=read",
  }));
  assert.equal(r.status, 200, await r.clone().text());
  return await r.json() as { device_code: string; user_code: string };
};
const decide = (who: string, userCode: string, approve: boolean) => decision.POST(new Request(`${SITE}/api/access/device/decision`, {
  method: "POST", headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: who }, body: JSON.stringify({ user_code: userCode, approve }),
}));
const redeem = (deviceCodeValue: string) => tokenRoute.POST(new Request(`${SITE}/api/oauth/token`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCodeValue }).toString(),
}));

test("device approvals: 20 an hour per person, whatever the addresses; an approval keeps its slot", async () => {
  const m = await member("devflood");
  // 30 codes from two IPv6 /64s (15 each, under the 30 an address may start), approved one by one
  // (one by one: every decision first reserves from the person's budget of 10 misses at a time)
  const codes = await Promise.all(Array.from({ length: 30 }, (_, i) => startCode(`2001:db8:4${i % 2}:1::${i + 1}`)));
  const statuses: number[] = [];
  for (const c of codes) statuses.push((await decide(m.header, c.user_code, true)).status);
  assert.deepEqual(tally(statuses), { 200: 20, 429: 10 });
  const redeemed = await Promise.all(codes.map(async (c) => (await redeem(c.device_code)).status));
  assert.equal(redeemed.filter((st) => st === 200).length, 20, "no more device tokens than approvals");
  const over = await decide(m.header, (await startCode("2001:db8:42:1::1")).user_code, true);
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  assert.match(((await over.json()) as { error: string }).error, /^You have tried to approve too many devices in the last hour — try again in \d+ min$/);
  // Declining is never limited: it creates nothing.
  const declined = await decide(m.header, (await startCode("2001:db8:42:1::2")).user_code, false);
  assert.equal(declined.status, 200);
});

test("device approvals: a code that is not waiting and a decline do not use up the hour", async () => {
  const m = await member("devhonest");
  for (let i = 0; i < 3; i++) assert.equal((await decide(m.header, "ZZZZ-ZZZZ", true)).status, 404);
  for (let i = 0; i < 2; i++) assert.equal((await decide(m.header, (await startCode("2001:db8:43:1::1")).user_code, false)).status, 200);
  const codes = await Promise.all(Array.from({ length: 20 }, (_, i) => startCode(`2001:db8:44:1::${i + 1}`)));
  const ok: number[] = [];
  for (const c of codes) ok.push((await decide(m.header, c.user_code, true)).status);
  assert.deepEqual(tally(ok), { 200: 20 });
});

test("device approvals: at most 100 working device tokens per person; the 409 keeps its slot", async () => {
  const docs = await getDocStore();
  const full = await member("devfull");
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => mintToken({ kind: "device", name: `laptop ${i + j}`, userId: full.id, scopes: ["read"] })));
  await mintToken({ kind: "device", name: "expired", userId: full.id, scopes: ["read"], ttlMs: 1 });
  const gone = await mintToken({ kind: "device", name: "revoked", userId: full.id, scopes: ["read"] });
  await docs.patch("tokens", gone.token.id, { revokedAt: new Date().toISOString() });
  await new Promise((r) => setTimeout(r, 5));

  const s = await startCode("2001:db8:45:1::1");
  const refused = await decide(full.header, s.user_code, true);
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /^You already have 100 devices signed in with phd login\. Revoke the ones you no longer use in Access → Devices, then approve this one\.$/);
  assert.equal((await redeem(s.device_code)).status, 400, "nothing was approved");

  const one = (await listLiveTokens({ userId: full.id })).tokens.find((t) => t.kind === "device")!;
  await revokeToken(one);
  const again = await startCode("2001:db8:45:1::2");
  assert.equal((await decide(full.header, again.user_code, true)).status, 200, "after revoking one");
  assert.equal((await redeem(again.device_code)).status, 200);

  // Someone at the cap cannot ask over and over: each 409 reads all their device tokens.
  const stuck = await member("devstuck");
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => mintToken({ kind: "device", name: `box ${i + j}`, userId: stuck.id, scopes: ["read"] })));
  const tries: number[] = [];
  for (let i = 0; i < 23; i++) tries.push((await decide(stuck.header, "ABCD-EFGH", true)).status);
  assert.deepEqual(tally(tries), { 409: 20, 429: 3 });
});

/* ── API keys: the 409 at the cap keeps its slot ──────────────────────────────────────────── */

test("API keys: someone at 100 keys gets 20 refusals an hour, then 429 — not an endless stream of 409s", async () => {
  const m = await member("keycap4");
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => mintToken({ kind: "api", name: `key ${i + j}`, userId: m.id, scopes: ["read"] })));
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) {
    statuses.push((await tokensRoute.POST(new Request(`${SITE}/api/access/tokens`, {
      method: "POST", headers: { "content-type": "application/json", [PRINCIPAL_HEADER]: m.header }, body: JSON.stringify({ name: `more ${i}` }),
    }))).status);
  }
  assert.deepEqual(tally(statuses), { 409: 20, 429: 5 });
});

/* ── client registration: an IPv6 caller is one /64 ───────────────────────────────────────── */

test("client registration: 30 an hour per IPv6 /64, not per address", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 32; i++) {
    statuses.push((await register.POST(new Request(`${SITE}/api/oauth/register`, {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `2001:db8:46:1::${i + 1}` },
      body: JSON.stringify({ client_name: `app ${i}`, redirect_uris: ["https://app.example.com/callback"] }),
    }))).status);
  }
  assert.deepEqual(tally(statuses), { 201: 30, 429: 2 });
});

/* ── the self-check probes the Sessions list's index ──────────────────────────────────────── */

test("the self-check reports the Sessions list's index when Firestore refuses it", { skip: FIRESTORE ? false : "the index probe runs on Firestore only (set FIRESTORE_EMULATOR_HOST)" }, async () => {
  const { cloudStatus } = await import("../src/lib/cloudStatus");
  refuseSessionsIndex = true;
  try {
    const status = await cloudStatus();
    assert.ok(status.indexes.declared.some((d) => d === `${PREFIX}_x_sessions (userId asc, expiresAt desc)`), status.indexes.declared.join("; "));
    assert.ok(status.indexes.missing?.some((m) => m.startsWith(`${PREFIX}_x_sessions (`) && m.includes("expiresAt")), `missing: ${status.indexes.missing?.join("; ")}`);
    assert.equal(status.checks.find((c) => c.id === "indexes")?.state, "warn");
  } finally {
    refuseSessionsIndex = false;
  }
});

/* ── the pages: rendered for real (esbuild + react-dom/server), with the data stubbed ─────── */

const STUBS: Record<string, string> = {
  "./useAccessList": "export function useAccessList(url) { return { data: globalThis.__a4Lists?.[url] ?? null, error: '', loaded: true, reload() {} }; }",
  "next/navigation": "export function useRouter() { return { refresh() {} }; }",
  "next/link": "import { createElement } from 'react'; export default function Link(p) { return createElement('a', { href: p.href, className: p.className }, p.children); }",
  "@/components/ui/LiveRefresh": "export function LiveRefresh() { return null; }",
  "../ui/Drawer": "export function Drawer(p) { return p.open ? p.children : null; }",
  "@/components/devices/DeviceRow": "export function DeviceRow() { return null; }",
  "@/lib/store": "export async function getStore() { return { listProjects: async () => globalThis.__a4Page.projects }; }",
  "@/lib/agentDownload": "export async function packagedVersion() { return '0.3.2'; }",
  "@/lib/devices": "export async function listDevices() { return globalThis.__a4Page.devices; }",
  "@/lib/claude/sessions": "export async function listSessions() { return []; }",
};
const ui = await (async () => {
  const { build } = await import("esbuild");
  const root = path.resolve(import.meta.dirname, "..");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { TokensTab } from "@/components/access/TokensTab";
        import { AppsTab } from "@/components/access/AppsTab";
        import { PersonSignIns } from "@/components/access/PersonSignIns";
        export { default as DevicesPage } from "@/app/devices/page";
        export { DeviceRow } from "@/components/devices/DeviceRow";
        import { DeviceRow as RealRow } from "./src/components/devices/DeviceRow";
        export const deviceRow = (device) => renderToStaticMarkup(createElement(RealRow, { device }));
        export const tokensTab = () => renderToStaticMarkup(createElement(TokensTab, { canAdmin: false }));
        export const appsTab = () => renderToStaticMarkup(createElement(AppsTab));
        export const signIns = (person) => renderToStaticMarkup(createElement(PersonSignIns, { person, self: false, onClose() {} }));`,
      resolveDir: root, loader: "tsx", sourcefile: "secAuth4-ui.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "stubs", setup(b) {
      const names = Object.keys(STUBS).map((k) => k.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|");
      b.onResolve({ filter: new RegExp(`^(${names})$`) }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js", resolveDir: root }));
    } }],
  });
  const file = path.join(DATA, "secAuth4-ui.cjs");
  writeFileSync(file, out.outputFiles[0].text);
  return createRequire(import.meta.url)(file) as {
    tokensTab(): string; appsTab(): string; signIns(person: unknown): string; DevicesPage(): Promise<unknown>; DeviceRow: unknown; deviceRow(device: unknown): string;
  };
})();
const g = globalThis as unknown as { __a4Lists: Record<string, unknown>; __a4Page: { projects: unknown[]; devices: unknown[] } };
const nowIso = new Date().toISOString();

test("Access → Tokens and Connected apps say when the list was cut short, and only then", () => {
  const token = { tid: "tok_a", kind: "api", name: "CI key", prefix: "phd_ab", scopes: ["read"], deviceId: null, clientId: null, userId: "u", userName: "u", createdAt: nowIso, lastUsedAt: null, expiresAt: null };
  const app = { clientId: "phdc_abcdefgh", name: "An app", redirectHosts: ["app.example.com"], createdAt: nowIso, lastUsedAt: null, tokens: 1, userIds: [] };
  g.__a4Lists = { "/api/access/tokens": { tokens: [token], complete: false }, "/api/access/clients": { clients: [app], complete: false } };
  assert.match(ui.tokensTab(), /<p class="muted">Not every token is listed: there are more than 50,000, and the list stops there\.<\/p>/);
  assert.match(ui.appsTab(), /<p class="muted">Not every app may be listed: there are more than 50,000 app grants, and the list stops there\.<\/p>/);
  g.__a4Lists = { "/api/access/tokens": { tokens: [token], complete: true }, "/api/access/clients": { clients: [app], complete: true } };
  assert.doesNotMatch(ui.tokensTab(), /Not every token/);
  assert.doesNotMatch(ui.appsTab(), /Not every app/);
});

test("People → Sign-ins shows an owner the tokens of that person, with Revoke", () => {
  // Nobody but the person saw a key of theirs, and an owner who removed their lost computer was sent to a list without it.
  const token = (tid: string, kind: string, userId: string) => ({ tid, kind, name: `${kind} of ${userId}`, prefix: "phd_ab", scopes: ["read"], deviceId: null, clientId: null, userId, userName: userId, createdAt: nowIso, lastUsedAt: null, expiresAt: null });
  g.__a4Lists = { "/api/access/sessions?user=sam": { sessions: [] }, "/api/access/tokens?all=1": { tokens: [token("a", "api", "sam"), token("b", "device", "sam"), token("c", "oauth_access", "sam"), token("d", "api", "kim")] } };
  const shown = ui.signIns({ id: "sam", name: "Sam" });
  const [devices, tokens] = shown.split('id="person-tokens"');
  assert.deepEqual([...devices.matchAll(/row-title">([^<]+)/g)].map((m) => m[1]), ["device of sam"]);
  assert.deepEqual([...(tokens ?? "").matchAll(/row-title">([^<]+)/g)].map((m) => m[1]), ["api of sam"]);
  assert.match(tokens, />Revoke</);
});

test("the Devices page tells each row whose device it is, so a member is not offered Rename / Remove on someone else's", async () => {
  const device = (id: string, userId: string | null) => ({ id, name: id, hostname: null, platform: null, agentVersion: null, userId, tokenId: null, createdAt: nowIso, lastSeenAt: nowIso, paths: {} });
  g.__a4Page = { projects: [], devices: [{ ...device("owners-laptop", "u_owner"), agentVersion: "0.3.1", backgroundSync: true }, device("old-box", null)] };
  const rows: Array<Record<string, unknown>> = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object" || !("props" in n)) return;
    const el = n as { type: unknown; props: { device?: Record<string, unknown>; children?: unknown } };
    if (el.type === ui.DeviceRow) rows.push(el.props.device!);
    walk(el.props.children);
  };
  walk(await ui.DevicesPage());
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((d) => d.userId), ["u_owner", null]);
  assert.deepEqual(rows.map((d) => d.update), ["0.3.2", null]);
  // …and whether that computer looks for changes while nobody works (#card1407): one that does not say so gets no line
  const words = rows.map((d) => /<span[^>]*>(Background sync \w+)<\/span>/.exec(ui.deviceRow(d))?.[1]);
  assert.deepEqual(words, ["Background sync on", undefined]);
  assert.match(ui.deviceRow({ ...rows[0], backgroundSync: false }), />Background sync off<\/span>/);
});
