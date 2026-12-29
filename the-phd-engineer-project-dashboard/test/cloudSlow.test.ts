import { afterEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { LIMIT_MS } from "../src/components/board/api";
import { standInForFirestore } from "./firestoreStandIn";

/*
  Settings -> Cloud when a part is slow or gives no answer (#card2011).

  >>> WHY a clock of its own: the page waits 30 seconds for all of its lines, and each state here takes about that long. This clock goes
  on by a tenth of a second whenever nothing else moves, so half a minute is over in a few milliseconds and comes out the same each time.
  >>> RESTRICTION: nothing may leave this process. An answer from the disk or the network would take hours on this clock. So the database
  is the stand-in of firestoreStandIn.ts, and the S3 storage answers in here, in place of `fetch`. The limits are those of production.
*/
delete process.env.PHD_TEST_DB_BACKEND; // this file chooses its own stores (see test/backend-override.mjs)
const ENV: Record<string, string> = {
  PHD_MODE: "hosted", PHD_PUBLIC_URL: "https://phd.example.com", PHD_SECRET: randomBytes(24).toString("hex"), PHD_CRON_SECRET: randomBytes(24).toString("hex"),
  PHD_DB_BACKEND: "firestore", PHD_S3_BUCKET: "phd-slow", PHD_S3_ENDPOINT: "https://storage.example.com",
  AWS_ACCESS_KEY_ID: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, AWS_SECRET_ACCESS_KEY: randomBytes(30).toString("base64"),
};
const MORE = ["K_SERVICE", "PHD_PLATFORM", "PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_API_KEY", "PHD_BACKUP_DIR", "PHD_DATABASE_URL", "PHD_DATABASE_ELSEWHERE", "PHD_PG_SCHEMA", "PHD_FIRESTORE_PREFIX",
  "PHD_DATA_DIR", "PHD_OBJECTS_BACKEND", "PHD_GCS_BUCKET", "PHD_S3_PREFIX", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "STORAGE_EMULATOR_HOST", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_CLIENT_IP_HEADER", "PHD_AUTH", "PHD_DISK_DURABLE"];
const NEVER = Infinity;

const { getDocStore, getObjectStore, getStore, resetStores } = await import("../src/lib/store");
const { FsObjectStore } = await import("../src/lib/store/fsObjects");
const { SETTINGS } = await import("../src/lib/store/collections");
const { resetConfigCache } = await import("../src/lib/config");
const { forgetSignInSettings } = await import("../src/lib/auth/signInSettings");
const { CHECK_MS, cloudStatus } = await import("../src/lib/cloudStatus");

interface Slow {
  /** Seconds until one answer comes, or NEVER. `list`: of the storage, to the question which files there are; `strangers`: the same, asked without the key. */
  database?: number; storage?: number; list?: number; strangers?: number; firebase?: number;
  /** How often the storage tells a stranger "too busy" before it answers the question. */
  busy?: number;
  /** What the bucket lets everybody do. */
  open?: ("read" | "list" | "write")[];
  env?: Record<string, string>;
  repair?: true;
}

const comes = (seconds: number, signal?: AbortSignal | null) => new Promise<void>((yes, no) => {
  if (!seconds) return yes();
  signal?.addEventListener("abort", () => no(signal.reason), { once: true });
  if (seconds !== NEVER) setTimeout(yes, seconds * 1000);
});

/** An S3 storage in this process, and Firebase beside it. */
function network({ storage = 0, list = storage, strangers = list, firebase = 0, busy = 0, open = [] }: Slow): typeof fetch {
  const files = new Map<string, Uint8Array>(), told = new Map<string, number>(), refused = () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
  return async (input, init) => {
    const url = new URL(String(input)), method = init!.method ?? "GET", stranger = !new Headers(init!.headers).has("authorization"), listing = url.searchParams.has("list-type");
    if (url.hostname !== "storage.example.com") {
      await comes(firebase, init!.signal);
      return Response.json({ projectId: "demo-phd", authorizedDomains: ["phd.example.com"] });
    }
    await comes(!listing ? storage : stranger ? strangers : list, init!.signal);
    const what = listing ? "list" : method === "PUT" ? "write" : "read", before = told.get(what) ?? 0;
    if (stranger && before < busy) { told.set(what, before + 1); return new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 }); }
    if (stranger && !open.includes(what)) return refused();
    if (listing) return new Response("<ListBucketResult></ListBucketResult>");
    if (method === "PUT") { files.set(url.pathname, init!.body as Uint8Array); return new Response(""); }
    if (method === "DELETE") { files.delete(url.pathname); return new Response(null, { status: 204 }); }
    const file = files.get(url.pathname);
    return file ? new Response(method === "HEAD" ? null : file as BodyInit) : new Response(method === "HEAD" ? null : "<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  };
}

let net = network({});
/** A quick server of a workspace in use. Its stores are there before the clock is, because to load them reads the disk. */
async function begin(t: TestContext, env: Record<string, string> = {}) {
  for (const name of [...Object.keys(ENV), ...MORE]) delete process.env[name];
  Object.assign(process.env, ENV, env);
  resetConfigCache(); resetStores(); forgetSignInSettings();
  delete (globalThis as unknown as { __phdClaimed?: boolean }).__phdClaimed;
  net = network({});
  t.mock.method(globalThis, "fetch", ((...asked) => net(...asked)) as typeof fetch);
  const db = standInForFirestore(), docs = await getDocStore();
  await getStore();
  await getObjectStore().get("nothing");
  const at = new Date(Date.now() - 5 * 3600_000).toISOString();
  await docs.set(SETTINGS, "claim", { by: "owner@example.com", at });
  await docs.set(SETTINGS, "housekeeping", { attachments: { deleted: 0, bytes: 0 }, bin: { purged: 0, objects: 0 }, skills: null, at });
  return db;
}

/** One check of a slow server: its lines, what it calls not checked, and the seconds that it took. */
async function look(t: TestContext, slow: Slow = {}) {
  const db = await begin(t, slow.env);
  net = network(slow);
  db.pause = () => comes(slow.database ?? 0);
  return onFastClock(t, slow);
}
async function onFastClock(t: TestContext, slow: Slow = {}) {
  const began = Date.now();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: began });
  t.mock.method(AbortSignal, "timeout", (ms: number) => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException("The time is over.", "TimeoutError")), ms); return c.signal; });
  let over = false;
  const answer = cloudStatus({ repair: slow.repair, req: new Request("http://127.0.0.1/api/cloud/status", { headers: { host: "phd.example.com", "x-forwarded-host": "phd.example.com", "x-forwarded-for": "203.0.113.7" } }) }).finally(() => { over = true; });
  while (!over) {
    assert.ok(Date.now() - began < 300_000, "after five minutes it still waits");
    await new Promise((r) => setImmediate(r));
    if (!over) t.mock.timers.tick(100);
  }
  const { checks, ok } = await answer, last = checks.at(-1)!;
  const line = (id: string) => checks.find((c) => c.id === id);
  return {
    ok, line, seconds: (Date.now() - began) / 1000,
    labels: checks.filter((c) => c.id !== "unasked").map((c) => c.label),
    loud: checks.filter((c) => c.state !== "ok").map((c) => c.id),
    unasked: last.id === "unasked" ? /there was no time left for (.+)\.$/.exec(last.detail)![1].split(/, | and /) : [],
  };
}
afterEach(() => { resetStores(); });

test("the whole check ends some seconds before the page stops waiting", () => {
  // The request is signed in first, which reads the database twice. At 2.4 seconds for each call (below) that is 4.8, and the answer has a way to go.
  assert.ok(CHECK_MS + 4_800 + 1_000 < LIMIT_MS, `${CHECK_MS} of ${LIMIT_MS}`);
});

test("a part that never answers is waited for once, however many are silent, and the page gets every line that it can have", async (t) => {
  const all = (await look(t)).labels;
  assert.deepEqual(all, ["Database", "Database write", "Indexes", "File storage", "Bucket folders", "Big files", "File privacy", "Encryption secret", "Public address", "Daily clean-up", "Visitor address", "Owner", "Sign-in"]);
  t.mock.reset();

  // The storage reads, writes and deletes, and the list of its files never comes.
  const list = await look(t, { list: NEVER });
  assert.deepEqual([list.labels, list.unasked, list.loud], [all, [], ["folders", "privacy"]]);
  assert.match(list.line("folders")!.detail, /^Could not check the folders: no answer within 15 seconds\.$/);
  assert.ok(list.seconds < 16, `${list.seconds} seconds`);
  t.mock.reset();

  // The same, and the bucket is open to everybody. Nothing else on the page would ever say so.
  const open = await look(t, { list: NEVER, open: ["read"] });
  assert.match(open.line("privacy")!.detail, /without any key, anyone can read a file\. /);
  assert.deepEqual([open.ok, open.labels], [false, all]);
  assert.ok(open.seconds < 16, `${open.seconds} seconds`);
  t.mock.reset();

  // The server's way out is cut.
  const cut = await look(t, { database: NEVER, storage: NEVER });
  assert.match(cut.line("db")!.detail, /^Could not reach Firestore: no answer within 15 seconds\.$/);
  assert.match(cut.line("bucket")!.detail, /^Could not write to the bucket phd-slow: no answer within 15 seconds\.$/);
  assert.deepEqual([cut.loud, cut.unasked], [["db", "bucket"], []]);
  assert.ok(cut.seconds < 16, `${cut.seconds} seconds`);
});

test("a database that is slow and well: the whole list where it fits, else the lines that it had no time for are named, and nothing is called broken", async (t) => {
  const all = (await look(t)).labels;
  t.mock.reset();
  for (const [slow, unasked] of [
    [{ database: 2.4 }, []],
    [{ database: 1.6, storage: 1.6 }, []],
    [{ database: 4 }, ["Indexes", "Daily clean-up", "Owner", "Sign-in"]],
    // A backup folder is read from the disk of this server, and Firebase asked over the network: neither has a time of its own.
    [{ database: 7.5, env: { PHD_BACKUP_DIR: "/nowhere", PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "demo-phd", PHD_FIREBASE_API_KEY: "a-made-up-key" } },
      ["Database write", "Indexes", "Daily clean-up", "Nightly backup", "Owner", "Sign-in", "Passwords (Firebase)"]],
  ] as [Slow, string[]][]) {
    const what = JSON.stringify(slow), found = await look(t, slow);
    assert.deepEqual(found.unasked, unasked, what);
    assert.deepEqual([...found.labels, ...found.unasked].sort(), [...all, ...(slow.env ? ["Nightly backup", "Passwords (Firebase)"] : [])].sort(), what);
    // "No answer within 0 seconds" stood beside a part that nobody had asked. One line says it for all, and says what to do.
    assert.deepEqual(found.loud, unasked.length ? ["unasked"] : [], what);
    if (unasked.length) assert.match(found.line("unasked")!.fix!, /^Start with any other line here that is not Working\. If there is none, press Create folders further down\. /);
    assert.equal(found.ok, true, what);
    assert.ok(found.seconds * 1000 <= CHECK_MS + 100, `${what}: ${found.seconds} seconds`);
    t.mock.reset();
  }
  // Create folders, the last step of a deploy and `phdctl check` wait for longer, so their list is never cut.
  const whole = await look(t, { database: 4, repair: true });
  assert.deepEqual([whole.labels, whole.loud], [all, []]);
  assert.ok(whole.seconds * 1000 > LIMIT_MS, `${whole.seconds} seconds`);
});

test("an open bucket is a failure also on a slow storage that leaves one question of a stranger without an answer, and a private one is no warning", async (t) => {
  // A warning leaves `ok` true, and a deploy onto the open bucket ended well.
  for (const repair of [undefined, true] as const) {
    const open = await look(t, { storage: 1.5, strangers: NEVER, open: ["read", "write"], repair });
    assert.equal(open.line("privacy")!.state, "fail", open.line("privacy")!.detail);
    // The list is the second of a stranger's three questions, and it took the time of the third.
    assert.match(open.line("privacy")!.detail, /without any key, anyone can read a file, store files\. /);
    assert.equal(open.ok, false);
    t.mock.reset();
    const shut = await look(t, { storage: 2.4, repair });
    assert.equal(shut.line("privacy")!.state, "ok", shut.line("privacy")!.detail);
    t.mock.reset();
  }
});

test("a deploy onto an open bucket stops also when the storage is slow and says that it is busy, or keeps only strangers waiting", async (t) => {
  // Three tries need more than the 5 seconds that a stranger has on the page. The deploy waits for longer, and had the same 5.
  for (const slow of [{ storage: 1.5, busy: 2 }, { storage: 2.4, busy: 1 }, { storage: 0.3, strangers: 6 }] as Slow[]) {
    const what = JSON.stringify(slow), open = await look(t, { ...slow, open: ["read"], repair: true });
    assert.deepEqual([open.ok, open.line("privacy")!.state], [false, "fail"], `${what}: ${open.line("privacy")!.detail}`);
    // deploy.sh and phdctl wait for two minutes.
    assert.ok(open.seconds < 100, `${what}: ${open.seconds} seconds`);
    t.mock.reset();
    const shut = await look(t, { ...slow, repair: true });
    assert.equal(shut.line("privacy")!.state, "ok", `${what}: ${shut.line("privacy")!.detail}`);
    t.mock.reset();
  }
});

test("a Mac whose PostgreSQL falls silent when it is asked for its settings is waited for once", async (t) => {
  const url = "postgresql://phd@127.0.0.1:1/phd";
  await begin(t, { PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "memory" });
  const store = await getStore(), docs = await getDocStore(), get = docs.get.bind(docs);
  // The app takes the database for PostgreSQL, and has these stores and this connection already.
  let silent = false;
  Object.assign(process.env, { PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: url });
  resetConfigCache();
  docs.get = ((coll: string, id: string) => (silent ? comes(NEVER) : get(coll, id))) as typeof docs.get;
  (globalThis as unknown as { __phdPg?: unknown }).__phdPg = new Map([[`phd\n${url}`, { ready: Promise.resolve({ get: () => { silent = true; return comes(NEVER); }, close: () => {} }), db: null }]]);
  assert.equal(await getStore(), store);
  const found = await onFastClock(t);
  assert.deepEqual([found.line("db-durable")?.state, found.line("db-durable")?.detail], ["warn", "Could not read the server's settings: no answer within 15 seconds."]);
  assert.deepEqual([found.line("cron"), found.line("owner"), found.line("providers"), found.unasked], [undefined, undefined, undefined, []]);
  assert.ok(found.seconds < 16, `${found.seconds} seconds`);
});

test("a disk that stores a new file and hangs at an old one is named, and the page still gets its lines (#card2005)", async (t) => {
  // The folder is there, because the server makes one when it starts. The store answers in here, as the storage above does.
  const dir = mkdtempSync(path.join(tmpdir(), "phd-slow-")), env = { PHD_PLATFORM: "macmini", PHD_DISK_DURABLE: "1", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const disk = async (first: number, old: number) => {
    await begin(t, env);
    const files = new Map<string, Buffer>(), its = FsObjectStore.prototype;
    t.mock.method(its, "put", async (key: string, data: string) => { await comes(first); files.set(key, Buffer.from(data)); });
    t.mock.method(its, "get", async (key: string) => files.get(key) ?? null);
    t.mock.method(its, "delete", async (key: string) => { files.delete(key); });
    t.mock.method(its, "listAfter", async () => { await comes(old); return []; });
    const found = await onFastClock(t);
    t.mock.reset();
    return found;
  };
  const hangs = await disk(0, NEVER);
  assert.equal(hangs.line("bucket")!.detail, "A new file was stored, but one that was there before could not be opened: no answer within 15 seconds.");
  assert.ok(hangs.seconds < 16, `${hangs.seconds} seconds`);
  // The first answer took so long that the time is over before the second one: a slow disk is not called a broken one.
  const late = await disk(12, NEVER);
  assert.deepEqual([late.line("bucket")!.state, late.unasked], ["ok", ["File storage (older files)", "Daily clean-up", "Owner", "Sign-in"]]);
  assert.ok(late.seconds * 1000 <= CHECK_MS + 100, `${late.seconds} seconds`);
});

test("a backup folder on a disk that hangs is named, and holds nothing else up", async (t) => {
  t.mock.method(fs, "readdir", () => comes(NEVER));
  const found = await look(t, { env: { PHD_BACKUP_DIR: "/nowhere" } });
  assert.deepEqual(found.loud, ["backup"]);
  assert.equal(found.line("backup")!.detail, "Could not read the backup folder: no answer within 15 seconds.");
  assert.match(found.line("backup")!.fix!, /PHD_BACKUP_DIR/);
  assert.ok(found.line("owner"));
});
