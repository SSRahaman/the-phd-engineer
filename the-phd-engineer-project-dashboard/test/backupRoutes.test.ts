import "./quarterHour";
import { after, afterEach, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// The hook of test/secLimits.test.ts, to load the proxy.
register(
  "data:text/javascript," + encodeURIComponent(`
    export async function resolve(spec, ctx, next) {
      if (/^next\\/(server|dist\\/.+)$/.test(spec) && !spec.endsWith(".js")) return next(spec + ".js", ctx);
      return next(spec, ctx);
    }`),
  import.meta.url,
);

/*
  Who may download the backup and the credentials file, and what is said about it (#card1351, #card1352).
  Every request goes through the proxy first and on to the route with the headers that the proxy left, as in
  the app. The file store is a folder that does not exist, so no file is written to the disk. The app makes the
  empty folder when it opens the store, and it is taken away at the end.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = path.join(os.tmpdir(), `phd-no-such-folder-${randomBytes(6).toString("hex")}`);
process.env.PHD_SECRET = "test-secret-for-the-backup-routes";
process.env.PHD_AUTH = "required";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";
delete process.env.PHD_MODE;
const { NextRequest } = await import("next/server");
const { default: proxy } = await import("../src/proxy");
const { listAudit } = await import("../src/lib/auth/audit");
const { localPrincipal, PRINCIPAL_HEADER, signPrincipal } = await import("../src/lib/auth/principal");
const { startSession } = await import("../src/lib/auth/sessions");
const { mintToken } = await import("../src/lib/auth/tokens");
const { viewerCookie } = await import("../src/lib/auth/viewer");
const { findUserByEmail } = await import("../src/lib/auth/users");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { AUDIT } = await import("../src/lib/store/collections");
const { checkBackup } = await import("../src/lib/backup/check");
const { backupsRunning } = await import("../src/lib/backup/download");
const { unlock } = await import("../src/lib/backup/locked");
const { fillCredentials } = await import("./backupWorkspace");
type RawStore = import("./backupWorkspace").RawStore;
const routes: Record<string, Partial<Record<string, (req: Request) => Promise<Response>>>> = {
  "/api/settings/backup": await import("../src/app/api/settings/backup/route"),
  "/api/settings/backup/credentials": await import("../src/app/api/settings/backup/credentials/route"),
};

const SITE = "https://phd.example.com", BACKUP = "/api/settings/backup", CREDENTIALS = `${BACKUP}/credentials`;
const PASSPHRASE = "müde Lampe klettert 47 Stufen";
const OURS = { origin: SITE, "sec-fetch-site": "same-origin" };

interface Call { site?: string; headers?: Record<string, string>; body?: string }
/** One request, as the browser sends it and as Next hands it on. */
async function send(method: string, at: string, { site = SITE, headers = {}, body }: Call = {}): Promise<Response> {
  const passed = await proxy(new NextRequest(`${site}${at}`, { method, body, headers: { host: new URL(site).host, ...headers } }));
  if (passed.headers.get("x-middleware-next") !== "1") return passed;
  const left = new Headers();
  for (const name of passed.headers.get("x-middleware-override-headers")!.split(",")) left.set(name, passed.headers.get(`x-middleware-request-${name}`)!);
  return routes[at][method]!(new Request(`${site}${at}`, { method, body, headers: left }));
}
/** A download that ends with its test. One that is left open waits five minutes for its reader. */
async function download(t: TestContext, headers: Record<string, string>, site = SITE): Promise<Response> {
  const res = await send("POST", BACKUP, { site, headers });
  t.after(() => res.body?.cancel().catch(() => {}));
  return res;
}
const lock = (headers: Record<string, string>, passphrase: unknown, site = SITE) =>
  send("POST", CREDENTIALS, { site, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ passphrase }) });
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

/**
 * What the audit log says, oldest first. No answer waits for its entry, so `expected` says how many must have come:
 * after a wait of a fixed length a busy PostgreSQL still owed the last one.
 */
async function audited(expected = 0): Promise<{ event: string; actor: string | null; detail: string | null; ip: string | null }[]> {
  await pause(5);
  let log = await listAudit();
  for (const until = Date.now() + 5000; log.length < expected && Date.now() < until;) { await pause(10); log = await listAudit(); }
  return log.reverse().map(({ event, actor, detail, ip }) => ({ event, actor, detail, ip }));
}

/** Everything the server printed, to look for what must never be in a log. */
const printed: string[] = [];
const real = { log: console.log, warn: console.warn, error: console.error };
for (const name of ["log", "warn", "error"] as const) console[name] = (...args: unknown[]) => { printed.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" ")); };

let store: RawStore, owner: Record<string, string>, refused: Record<string, Record<string, string>>;
let world: Awaited<ReturnType<typeof fillCredentials>>;
before(async () => {
  world = await fillCredentials();
  store = (await getStore()) as RawStore;
  const people = { owner: (await findUserByEmail("owner@example.com"))!, member: (await findUserByEmail("member@example.com"))! };
  const cookie = async (id: string) => (await startSession(id, new Request(SITE))).setCookie.split(";")[0];
  const token = async (kind: "api" | "device" | "oauth_access") => ({ authorization: `Bearer ${(await mintToken({ kind, name: kind, userId: people.owner.id, scopes: ["admin"] })).raw}` });
  owner = { ...OURS, cookie: await cookie(people.owner.id), "x-forwarded-for": "203.0.113.7" };
  refused = {
    "somebody who is not signed in": OURS,
    "a member": { ...OURS, cookie: await cookie(people.member.id) },
    "a guest": { ...OURS, cookie: viewerCookie(new Request(SITE), "guest@example.com").split(";")[0] },
    "an owner's token": await token("api"),
    "a computer's token": await token("device"),
    "an app's token": await token("oauth_access"),
    "a page of another website, with the owner's cookie": { ...owner, origin: "https://evil.example.com", "sec-fetch-site": "cross-site" },
    "a request that does not say where it comes from": { cookie: owner.cookie },
  };
  await forget();
});
/** Each test starts with an empty audit log. */
async function forget() {
  const docs = await getDocStore();
  await pause(5);
  for (const { id } of await docs.query(AUDIT, { limit: 100 })) await docs.delete(AUDIT, id);
}
afterEach(forget);
after(() => { Object.assign(console, real); resetStores(); rmSync(process.env.PHD_DATA_DIR!, { recursive: true, force: true }); });

test("an owner downloads the whole workspace, and the audit log says so", async (t) => {
  assert.equal((await send("GET", BACKUP, { headers: owner })).status, 200, "the page asks first whether it may");
  const res = await download(t, owner);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition")!, /^attachment; filename="phd-backup-\d{4}-\d\d-\d\d\.tar\.gz"$/);
  assert.deepEqual(["content-type", "cache-control", "x-content-type-options"].map((h) => res.headers.get(h)), ["application/gzip", "private, no-store", "nosniff"]);
  const found = await checkBackup(res.body as unknown as AsyncIterable<Uint8Array>);
  assert.deepEqual([found.dashboard, found.docs.users, found.rows.forge_credentials], [SITE, 2, 2]);
  assert.equal(backupsRunning(), 0);
  const [began, ended, ...more] = await audited(2);
  assert.deepEqual([began, more], [{ event: "backup.download", actor: "Olive Owner", detail: null, ip: "203.0.113.7" }, []]);
  assert.deepEqual([ended.event, ended.actor], ["backup.done", "Olive Owner"]);
  assert.match(ended.detail!, /^[\d.]+ KB$/);
});

test("nobody else may, by neither way, and nothing is read for them", async () => {
  const { rawReadAfter } = store;
  store.rawReadAfter = async () => assert.fail("a table was read");
  try {
    for (const [who, headers] of Object.entries(refused)) {
      const ask = await send("GET", BACKUP, { headers });
      // Asking changes nothing and says nothing, so only the two that download have to come from our own page.
      if (!who.includes("page") && !who.includes("where")) assert.ok([401, 403].includes(ask.status), `${who} asks: ${ask.status}`);
      for (const res of [await send("POST", BACKUP, { headers }), await lock(headers, PASSPHRASE)]) {
        assert.ok([401, 403].includes(res.status), `${who}: ${res.status}`);
        assert.equal(res.headers.get("content-disposition"), null);
        assert.ok((await errorOf(res)).length > 10);
      }
    }
  } finally { store.rawReadAfter = rawReadAfter; }
  assert.deepEqual(await audited(), []);
});

test("the routes keep them out also without the proxy in front", async () => {
  const signed = (is: object) => ({ [PRINCIPAL_HEADER]: signPrincipal({ ...localPrincipal(), kind: "user", ...is }) });
  const callers = {
    "nobody": OURS, "a member": { ...OURS, ...signed({ role: "member", scopes: ["read", "write"] }) }, "a token": { ...OURS, ...signed({ kind: "token", tokenId: "t" }) },
    "another website": { ...signed({}), origin: "https://evil.example.com" }, "a request without an origin": signed({}),
  };
  for (const [who, headers] of Object.entries(callers)) for (const [at, route] of Object.entries(routes)) {
    const res = await route.POST!(new Request(`${SITE}${at}`, { method: "POST", headers, body: JSON.stringify({ passphrase: PASSPHRASE }) }));
    assert.ok([401, 403].includes(res.status), `${who} at ${at}: ${res.status}`);
  }
  assert.deepEqual(await audited(), []);
});

test("the credentials file comes for a passphrase, which is written nowhere", async () => {
  const res = await lock(owner, PASSPHRASE);
  assert.deepEqual([res.status, res.headers.get("cache-control")], [200, "private, no-store"]);
  const text = await res.text(), answer = JSON.parse(text) as { name: string; file: string; holds: Record<string, number>; unreadable: string[] };
  assert.deepEqual([answer.holds.gitSignIns, answer.holds.passwords, answer.unreadable], [2, 1, []]);
  assert.deepEqual((await unlock(answer.file, PASSPHRASE)).passwords.map((p) => p.passwordHash), [world.passwordHash]);
  const log = await audited(1);
  assert.deepEqual(log, [{ event: "backup.credentials", actor: "Olive Owner", detail: null, ip: "203.0.113.7" }], "that it was made, and not what is in it");
  const said = { "the answer": text + JSON.stringify([...res.headers]), "the audit log": JSON.stringify(log), "the server's own log": printed.join("\n") };
  for (const [where, words] of Object.entries(said)) {
    for (const [what, value] of Object.entries({ passphrase: PASSPHRASE, ...world.secrets })) assert.ok(!words.includes(value), `${what} is in ${where}`);
  }
});

test("a weak passphrase is refused with the reason, and no file is made", async () => {
  for (const [weak, why] of [["short", "Use at least 10 characters"], ["1234567890", "Do not use letters or numbers in a row, like 1234567890. They are tried first"], [undefined, "Use at least 10 characters"], [["a"], "Use at least 10 characters"]] as const) {
    const res = await lock(owner, weak);
    assert.deepEqual([res.status, res.headers.get("cache-control"), await errorOf(res)], [400, "private, no-store", why]);
  }
  const long = await lock(owner, "x".repeat(20_000));
  assert.equal(long.status, 413);
  assert.deepEqual(await audited(), []);
});

test("two downloads at once are enough for one server", async (t) => {
  const running = [await download(t, owner), await download(t, owner)];
  for (const res of [await send("GET", BACKUP, { headers: owner }), await download(t, owner)]) {
    assert.equal(res.status, 429);
    assert.match(await errorOf(res), /^Two backup downloads are running already\. Wait until one has finished/);
  }
  await Promise.all(running.map((r) => r.body!.cancel()));
  assert.equal(backupsRunning(), 0);
  assert.equal((await send("GET", BACKUP, { headers: owner })).status, 200);
  assert.deepEqual((await audited(4)).slice(2).map((a) => [a.event, a.detail]), [["backup.broken", "the browser stopped it"], ["backup.broken", "the browser stopped it"]]);
});

test("also when all of them come at the same moment", async (t) => {
  const all = await Promise.all(Array.from({ length: 5 }, () => download(t, owner)));
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 429, 429, 429]);
  assert.equal(backupsRunning(), 2);
  assert.deepEqual((await audited(2)).map((a) => a.event), ["backup.download", "backup.download"], "a refused one did not start");
  await Promise.all(all.map((r) => r.status === 200 && r.body!.cancel()));
  await audited(4);   // the two that were stopped: the next test must not find them
});

test("a failure in the middle breaks the download off, and the audit log says why", async (t) => {
  const { rawReadAfter } = store;
  store.rawReadAfter = async (table, ...rest) => { if (table === "projects") throw new Error("the database went away"); return rawReadAfter.call(store, table, ...rest); };
  try {
    const res = await download(t, owner);
    await assert.rejects(res.arrayBuffer(), /the database went away/);
  } finally { store.rawReadAfter = rawReadAfter; }
  assert.deepEqual((await audited(2)).map((a) => [a.event, a.detail]), [["backup.download", null], ["backup.broken", "the database went away"]]);
  assert.ok(printed.some((line) => line.includes("[backup]") && line.includes("the database went away")));
});

test("on a dashboard without sign-in its owner may, and nobody else", async (t) => {
  process.env.PHD_AUTH = "";
  delete process.env.PHD_PUBLIC_URL;
  const site = "http://localhost:3000", here = { origin: site, "sec-fetch-site": "same-origin" };
  try {
    const res = await download(t, here, site);
    assert.equal((await checkBackup(res.body as unknown as AsyncIterable<Uint8Array>)).dashboard, site);
    assert.equal((await lock(here, PASSPHRASE, site)).status, 200);
    for (const headers of [refused["an owner's token"], { origin: "https://evil.example.com", "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "cross-site" }, {}]) {
      for (const no of [await download(t, headers, site), await lock(headers, PASSPHRASE, site)]) assert.ok([401, 403].includes(no.status), JSON.stringify(headers));
    }
  } finally { process.env.PHD_AUTH = "required"; process.env.PHD_PUBLIC_URL = SITE; }
});

test("a passphrase that is too long is refused, and the page does not cut it", async () => {
  // A field with a limit cuts a pasted passphrase without a word. The file would then open only with a part of it.
  const res = await lock(owner, "müde Lampe klettert ".repeat(15));
  assert.deepEqual([res.status, await errorOf(res)], [400, "Use at most 256 characters"]);
  const page = readFileSync(path.join(import.meta.dirname, "../src/components/BackupTab.tsx"), "utf8");
  assert.equal(page.match(/type="password"/g)?.length, 2);
  assert.doesNotMatch(page, /maxLength/);
});

test("the Access page has words for each of these events", () => {
  const page = readFileSync(path.join(import.meta.dirname, "../src/components/access/AuditTab.tsx"), "utf8");
  for (const event of ["backup.download", "backup.done", "backup.broken", "backup.credentials"]) assert.ok(page.includes(`"${event}": "`), event);
});
