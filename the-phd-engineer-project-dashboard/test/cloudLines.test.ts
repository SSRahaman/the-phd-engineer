import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeGcs } from "./fakeGcs";
import { startFakeS3 } from "./fakeS3";
import { standInForFirestore } from "./firestoreStandIn";

/*
  Settings -> Cloud on the three kinds of server: Cloud Run, a Mac, and a rented server (#card1918).

  >>> WHY: a warning that is no warning teaches people to skip the real ones (#card1917). Readers of that fix found more of them,
  nearly all away from Cloud Run, where no test had looked. So each kind is asked twice here: when all is well, no line may warn,
  and when something is broken, each line that warns says what to do on THAT server.
*/
const key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
const S3_BUCKET = `phd-lines-${randomBytes(5).toString("hex")}`;
const s3 = await startFakeS3({ buckets: [S3_BUCKET], ...key });
const gcs = await startFakeGcs();
const dir = mkdtempSync(path.join(os.tmpdir(), "phd-lines-"));
mkdirSync(path.join(dir, "backups"));

const ADDRESS = "https://phd.example.com";
const COMMON = { PHD_MODE: "hosted", PHD_DATA_DIR: dir, PHD_PUBLIC_URL: ADDRESS, PHD_SECRET: randomBytes(24).toString("hex"), PHD_CRON_SECRET: randomBytes(24).toString("hex") };
/** How a request arrives through a proxy that names the visitor. */
const PROXIED = { host: "phd.example.com", "x-forwarded-host": "phd.example.com", "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
interface Kind { env: Record<string, string>; asks: Record<string, string>; code: RegExp; elsewhere: RegExp; start: RegExp; log: RegExp }
const KINDS: Record<string, Kind> = {
  "Cloud Run": {
    env: { K_SERVICE: "phd-engineer", PHD_DB_BACKEND: "firestore", PHD_GCS_BUCKET: "phd-test", STORAGE_EMULATOR_HOST: gcs.address },
    asks: PROXIED, code: /enter the setup code the deploy script printed\.$/, elsewhere: /phdctl|macmini|restart/,
    start: /^Run \.\/deploy\/deploy\.sh again .* the job phd-engineer-housekeeping in Cloud Scheduler, which starts it every night\. If .*deploy\/README\.md, "The daily clean-up without Cloud Scheduler"\.$/, log: /Google Cloud console, service phd-engineer, Logs\.$/,
  },
  "a Mac": {
    env: { PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_DISK_DURABLE: "1", PHD_BACKUP_DIR: path.join(dir, "backups") },
    // `phdctl check` asks on the Mac itself. Next adds the two last headers to a request that has neither (next/dist/server/base-server.js).
    asks: { host: "127.0.0.1:4319", "x-forwarded-host": "127.0.0.1:4319", "x-forwarded-for": "127.0.0.1" },
    code: /sudo \/opt\/phd\/bin\/phdctl setup-code\.$/, elsewhere: /deploy\/deploy\.sh/,
    start: /^Start it by hand on the Mac: sudo \/opt\/phd\/bin\/phd-cron\.sh housekeeping\. .*deploy\/macmini\/setup\.sh again/, log: /sudo \/opt\/phd\/bin\/phdctl logs app\.$/,
  },
  "a rented server": {
    env: { PHD_DB_BACKEND: "firestore", PHD_S3_BUCKET: S3_BUCKET, PHD_S3_ENDPOINT: s3.endpoint, AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey },
    // The whole deploy would put a second dashboard on Cloud Run. Its step `provision` starts no service.
    asks: PROXIED, code: /enter the setup code you set as PHD_SETUP_CODE\.$/, elsewhere: /phdctl|macmini|deploy\/deploy\.sh (?!provision )/,
    start: /^Start it by hand on the server, with the line that deploy\/CLOUDS\.md gives .*\(sudo crontab -e\)\.$/, log: /the log has the whole error \(the dashboard's own log on the server\)\.$/,
  },
};
const OURS = [...new Set([...Object.keys(COMMON), ...Object.values(KINDS).flatMap((k) => Object.keys(k.env)), "PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_API_KEY", "PHD_DATABASE_URL", "PHD_DATABASE_ELSEWHERE", "PHD_OBJECTS_DIR"])];
for (const name of [...OURS, "PHD_S3_PREFIX", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "PHD_GCS_PREFIX", "PHD_FIRESTORE_PREFIX", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_CLIENT_IP_HEADER", "PHD_SQLITE_FILE", "PHD_SETUP_CODE"]) delete process.env[name];

const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { SETTINGS } = await import("../src/lib/store/collections");
const { openSqlite } = await import("../src/lib/store/sqlite/db");
const { resetConfigCache } = await import("../src/lib/config");
const { forgetSignInSettings, setUpHint } = await import("../src/lib/auth/signInSettings");
const { cleanupCheck, cloudStatus, noteScheduled } = await import("../src/lib/cloudStatus");
const { lastHousekeeping } = await import("../src/lib/files");
const { faultLine } = await import("../src/lib/fmt");
const { POST: cronSetup } = await import("../src/app/api/cron/setup/route");
type Line = Awaited<ReturnType<typeof cloudStatus>>["checks"][number];

test.after(async () => { await gcs.close(); await s3.close(); resetStores(); rmSync(dir, { recursive: true, force: true }); });
afterEach(() => { gcs.before = null; s3.before = null; indexed = () => null; });

/*
  Firestore refuses a query that filters on one field and sorts by another until its index is there. The stand-in knows no indexes, so a
  test says here what comes of each such query. Null: it is answered.
*/
let indexed: (filters: string) => Error | null | Promise<Error | null> = () => null;
const noIndex = () => Object.assign(new Error("9 FAILED_PRECONDITION: The query requires an index."), { code: 9 });
const noAnswer = () => Object.assign(new Error("14 UNAVAILABLE: The service is currently unavailable."), { code: 14 });
{
  type Query = { q: { where?: unknown[][]; order?: unknown }; get(moment?: unknown): Promise<unknown> };
  const proto = (standInForFirestore().collection("x") as unknown as { constructor: { prototype: Query } }).constructor.prototype, get = proto.get;
  proto.get = async function (this: Query, moment) {
    const { where = [], order } = this.q, no = where.length && order ? await indexed(String(where)) : null;
    if (no) throw no;
    return get.call(this, moment);
  };
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** A server of this kind whose workspace has an owner. `owned: false`: nobody claimed it yet. */
async function begin(kind: Kind, { owned = true, without = [] as string[], env = {} as Record<string, string> } = {}) {
  for (const name of OURS) delete process.env[name];
  Object.assign(process.env, COMMON, kind.env, env);
  for (const name of without) delete process.env[name];
  resetConfigCache(); resetStores();
  if (kind.env.PHD_DB_BACKEND === "firestore") standInForFirestore();
  const docs = await getDocStore();
  // Claimed just now: the first clean-up is still to come (`cleanupCheck`).
  if (owned) await docs.set(SETTINGS, "claim", { by: "owner@example.com", at: hoursAgo(0) });
  else await docs.delete(SETTINGS, "claim");
  for (const id of ["housekeeping", "restored", "housekeeping-scheduled"]) await docs.delete(SETTINGS, id);
  // What a new instance knows: nothing.
  delete (globalThis as unknown as { __phdClaimed?: boolean }).__phdClaimed;
  forgetSignInSettings();
  return docs;
}
const ask = (kind: Kind, asks: Record<string, string> = kind.asks) => cloudStatus({ req: new Request("http://127.0.0.1/api/cloud/status", { headers: asks }) });
const line = (lines: Line[], id: string) => lines.find((c) => c.id === id)!;
const loud = (lines: Line[]) => lines.filter((c) => c.state !== "ok");

for (const [name, kind] of Object.entries(KINDS)) {
  test(`${name}: when all is well, no line warns`, async () => {
    await begin(kind);
    const s = await ask(kind);
    assert.deepEqual(loud(s.checks), []);
    assert.equal(s.ok, true);
    assert.ok(s.checks.length >= 8, s.checks.map((c) => c.id).join(" "));
    assert.equal(line(s.checks, "url").detail, ADDRESS);
  });

  test(`${name}: what is broken warns, and each warning says what to do on this server`, async () => {
    await begin(kind, { owned: false, without: ["PHD_SECRET", "PHD_CRON_SECRET"], env: { PHD_PUBLIC_URL: "phd.example.com" } });
    if (kind.env.PHD_GCS_BUCKET) gcs.before = () => 403;
    if (kind.env.PHD_S3_BUCKET) s3.before = () => ({ status: 403, code: "AccessDenied" });
    // A proxy that keeps the visitor's address to itself, and passes its own name on (nginx does unless it is told otherwise).
    const s = await ask(kind, { host: "127.0.0.1:4319", "x-forwarded-host": "127.0.0.1:4319", "x-forwarded-for": "127.0.0.1", referer: `${ADDRESS}/settings?tab=cloud` });
    const found = loud(s.checks);
    assert.deepEqual(found.map((c) => c.id), [...(kind.env.PHD_OBJECTS_BACKEND === "fs" ? [] : ["bucket"]), "secret", "url", "cron", "client-ip", "owner"]);
    for (const c of found) {
      assert.match(c.fix!, /^[A-Z][^]{20,}\.$|phdctl check$|[a-z]\.$/, c.label);
      assert.doesNotMatch(c.fix!, kind.elsewhere, c.label);
    }
    assert.match(line(found, "owner").fix!, kind.code);
    assert.equal(s.ok, false);
  });

  test(`${name}: an address that is only half of one, or more than one, is a failure, because nobody who is signed out gets a page`, async () => {
    for (const [typed, state] of [
      ["phd.example.com", "fail"], ["phd.example.com:4319", "fail"], ["https//phd.example.com", "fail"], ["ftp://phd.example.com", "fail"],
      [`${ADDRESS}/app`, "fail"], [`${ADDRESS}/login?next=/`, "fail"], [`${ADDRESS}#a`, "fail"], ["https://you@phd.example.com", "fail"],
      ["http://192.0.2.10:4319", "ok"], [`${ADDRESS}/`, "ok"], ["https://PHD.Example.com:443", "ok"],
    ] as const) {
      await begin(kind, { env: { PHD_PUBLIC_URL: typed } });
      const c = line((await ask(kind)).checks, "url");
      assert.equal(c.state, state, typed);
      if (state === "fail") assert.match(c.fix!, kind.env.K_SERVICE ? /^Run \.\/deploy\/deploy\.sh --url https:\/\/your\.domain with the address that people use\. / : /^Set PHD_PUBLIC_URL to the address people use, with https:\/\/ in front and nothing after the name\. /);
    }
  });

  test(`${name}: another check that writes at the same moment is no fault, and a write that does not land still is one`, async () => {
    // The page open in two windows, or the last step of a deploy: every check writes one document and reads it back.
    const docs = await begin(kind), set = docs.set.bind(docs);
    docs.set = (async (coll: string, id: string, data: Record<string, unknown>) => { await set(coll, id, data); await set(coll, id, { at: "2026-12-29T00:00:00.000Z", by: "another check" }); }) as typeof docs.set;
    assert.match(line((await ask(kind)).checks, "db-write").detail, /^Wrote and read back a document in \d+ ms\.$/);
    docs.set = (async () => {}) as typeof docs.set;
    const lost = line((await ask(kind)).checks, "db-write");
    assert.deepEqual([lost.state, lost.detail], ["fail", "A document was written but did not read back."]);
    docs.set = set as typeof docs.set;
    assert.equal(line((await ask(kind)).checks, "db-write").state, "ok");
  });

  test(`${name}: a question that failed is never the answer "nobody", and says to ask again`, async () => {
    const docs = await begin(kind), get = docs.get.bind(docs);
    docs.get = (async (coll: string, id: string) => { if (id === "claim" || id === "signIn") throw new Error("The database was away for a moment."); return get(coll, id); }) as typeof docs.get;
    const found = loud((await ask(kind)).checks);
    // One of the questions that need an index reads how long a sign-in lasts, so on Firestore that line says it too.
    assert.deepEqual(found.map((c) => c.id), [...(kind.env.PHD_DB_BACKEND === "firestore" ? ["indexes"] : []), "cron", "owner", "providers"]);
    for (const c of found) assert.deepEqual([c.state, c.fix], ["warn", "Open this page again in a few minutes."], c.label);
    assert.equal(line(found, "owner").detail, "Could not read whether the workspace has an owner.");
    assert.equal(line(found, "cron").detail, "Could not read when it last ran: The database was away for a moment.");
  });

  /*
    >>> WHY: a firewall that drops what is sent to the database gives no error. Each line that reads it waited for ever, so
    `phdctl check` printed nothing. Here the wait of 15 seconds ends once and at once, so whatever waits a second time never ends.
    (Not the clock of node:test: it breaks on the timers that `fetch` sets for itself.)
  */
  test(`${name}: a database that stops answering is waited for once, and the lines that do not need it are there (#card1920)`, async () => {
    const silent = async (hang: (store: Awaited<ReturnType<typeof getStore>>, docs: Awaited<ReturnType<typeof getDocStore>>, never: () => Promise<never>) => void) => {
      const docs = await begin(kind), store = await getStore();
      const real = globalThis.setTimeout;
      let over = () => {}, asked = 0;
      globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => { if (ms === 15_000) over = fn; return real(fn, ms, ...rest); }) as typeof setTimeout;
      hang(store, docs, () => { if (!asked++) setImmediate(() => over()); return new Promise<never>(() => {}); });
      try {
        const { checks } = await cloudStatus({ scheduled: true, req: new Request("http://127.0.0.1/api/cron/setup", { headers: kind.asks }) });
        for (const id of ["bucket", "secret", "url", "client-ip"]) assert.equal(line(checks, id)?.state, "ok", id);
        for (const id of ["owner", "providers"]) assert.equal(line(checks, id), undefined, `${id} would have waited as well`);
        return checks;
      } finally { globalThis.setTimeout = real; }
    };
    const first = await silent((store, _docs, never) => { store.ping = never; });
    assert.equal(line(first, "db").state, "fail"); assert.match(line(first, "db").detail, /^Could not reach .*: no answer within 15 seconds\.$/);
    for (const id of ["db-write", "indexes", "cron"]) assert.equal(line(first, id), undefined, id);

    const write = await silent((_store, docs, never) => { docs.set = never; });
    assert.equal(line(write, "db").state, "ok");
    assert.deepEqual([line(write, "db-write").state, line(write, "db-write").detail], ["fail", "Could not write a document: no answer within 15 seconds."]);
    for (const id of ["indexes", "cron"]) assert.equal(line(write, id), undefined, id);

    const later = await silent((_store, docs, never) => { const get = docs.get.bind(docs); docs.get = ((coll: string, id: string) => (id === "housekeeping" ? never() : get(coll, id))) as typeof docs.get; });
    assert.equal(line(later, "db-write").state, "ok");
    assert.deepEqual([line(later, "cron").state, line(later, "cron").detail], ["warn", "Could not read when it last ran: no answer within 15 seconds."]);
  });

  test(`${name}: a PHD_IDENTITY that nobody knows stops every sign-in, and to wait is no way out (#card1918)`, async () => {
    await begin(kind, { env: { PHD_IDENTITY: "firbase" } });
    const found = loud((await ask(kind)).checks);
    assert.deepEqual(found.map((c) => [c.id, c.state, c.detail]), [["providers", "fail", 'Nobody can sign in. The setting PHD_IDENTITY is "firbase", and the dashboard knows only app and firebase.']]);
    assert.match(found[0].fix!, kind.env.K_SERVICE ? /^Run \.\/deploy\/deploy\.sh --identity app if .*, or with --identity firebase if Firebase does\.$/
      : kind.env.PHD_PLATFORM ? /^On the Mac, run bash deploy\/macmini\/setup\.sh again / : /^Set PHD_IDENTITY to app if .*, or to firebase if Firebase does\. .* restart it\.$/);
  });

  test(`${name}: passwords in Firebase: a setting that is missing and a key that Google refuses each have their own way out`, async () => {
    const real = globalThis.fetch, FIREBASE = { PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "demo-phd" };
    // What Google answers when the key's API restrictions leave Identity Toolkit out. The guides tell people to set such a list.
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => (String(input instanceof Request ? input.url : input).startsWith("https://identitytoolkit.googleapis.com/")
      ? Response.json({ error: { code: 403, message: "Requests to this API are blocked.", status: "PERMISSION_DENIED", details: [{ reason: "API_KEY_SERVICE_BLOCKED" }] } }, { status: 403 }) : real(input, init))) as typeof fetch;
    try {
      await begin(kind, { env: FIREBASE });
      const none = line((await ask(kind)).checks, "firebase");
      assert.equal(none.state, "fail");
      assert.match(none.detail, /, but PHD_FIREBASE_API_KEY is not set: /, "a name with a small first letter is another name");
      assert.match(none.fix!, /^Firebase console → Project settings → General shows /);
      await begin(kind, { env: { ...FIREBASE, PHD_FIREBASE_API_KEY: "a-made-up-key" } });
      const shut = line((await ask(kind)).checks, "firebase");
      assert.equal(shut.state, "fail");
      assert.match(shut.fix!, /API restrictions .*Identity Toolkit API and Token Service API/);
      assert.match(shut.fix!, kind.env.K_SERVICE ? /To use another key, store it and run \.\/deploy\/deploy\.sh again: / : /To use another key, set PHD_FIREBASE_API_KEY in this server's environment/);
      for (const fix of [none.fix!, shut.fix!, setUpHint("google")]) assert.doesNotMatch(fix, kind.env.K_SERVICE ? /phdctl|macmini/ : /deploy\/deploy\.sh/);
    } finally { globalThis.fetch = real; }
  });

  test(`${name}: the clean-up says when it last ran, and warns only when somebody has to look (#card1921)`, async () => {
    const docs = await begin(kind), what = "Old unused files and expired Bin entries are removed once a day.";
    const part = { deleted: 0, bytes: 0 }, bin = { purged: 0, objects: 0 }, skills = { uploads: 0, purged: 0, files: 0, bytes: 0, sweep: "done" };
    /** The line, all in hours ago: the last run, since when the Bin fails with `fault`, the claim, a restore, a deploy that set up the job. */
    const say = async (o: { ran?: number; fault?: string; since?: number; claimed?: number; restored?: number; scheduled?: number }) => {
      for (const id of ["housekeeping", "restored", "housekeeping-scheduled", "claim"]) await docs.delete(SETTINGS, id);
      if (o.claimed !== undefined) await docs.set(SETTINGS, "claim", { by: "owner@example.com", at: hoursAgo(o.claimed) });
      if (o.restored !== undefined) await docs.set(SETTINGS, "restored", { mark: "m", at: hoursAgo(o.restored) });
      if (o.scheduled !== undefined) await docs.set(SETTINGS, "housekeeping-scheduled", { at: hoursAgo(o.scheduled) });
      if (o.ran !== undefined) await docs.set(SETTINGS, "housekeeping", { attachments: part, bin: o.fault ? { ...bin, error: o.fault, ...(o.since !== undefined && { since: hoursAgo(o.since) }) } : bin, skills, at: hoursAgo(o.ran) });
      const c = line((await ask(kind)).checks, "cron");
      if (c.fix) assert.doesNotMatch(c.fix, kind.elsewhere);
      return c;
    };
    const well = async (o: Parameters<typeof say>[0], detail: string) => assert.deepEqual(await say(o), { id: "cron", label: "Daily clean-up", state: "ok", detail: `${what} ${detail}` }, JSON.stringify(o));
    const ill = async (o: Parameters<typeof say>[0], detail: string | RegExp, fix: RegExp) => {
      const c = await say(o);
      assert.equal(c.state, "warn", JSON.stringify(o)); assert.match(c.fix!, fix);
      if (typeof detail === "string") assert.equal(c.detail, detail); else assert.match(c.detail, detail);
    };

    await well({}, "The first run is in the coming night.");
    await well({ claimed: 30 }, "The first run is in the coming night.");
    await well({ claimed: 900, ran: 5 }, "Last run: 5 hours ago.");
    await well({ claimed: 900, ran: 49 }, "Last run: 2 days ago.");
    const bad = "Last run: 5 hours ago. A part of it failed and is tried again in the next one.";
    await well({ claimed: 900, ran: 5, fault: "no", since: 29 }, bad);
    await well({ claimed: 900, ran: 5, fault: "no" }, bad);                                     // written before a part knew since when
    // A backup of another server was loaded here yesterday: its last run is no run of this one.
    await well({ claimed: 900, restored: 20, ran: 200 }, "The first run is in the coming night.");
    await well({ claimed: 900, restored: 20, ran: 5, fault: "no", since: 200 }, bad);
    // A deploy has just set up the job: nobody has anything left to do but to wait for the night.
    await well({ claimed: 900, ran: 144, scheduled: 0 }, "Last run: 6 days ago. The next one is in the coming night.");
    await well({ claimed: 900, scheduled: 0 }, "The first run is in the coming night.");

    await ill({ claimed: 60 }, "It has never run, although the first nights are over. Old unused files and expired Bin entries stay until it runs.", kind.start);
    await ill({ claimed: 900, restored: 60, ran: 200 }, /^It has never run, although the first nights are over\. /, kind.start);
    await ill({ claimed: 900, ran: 75 }, "It has stopped. Last run: 3 days ago. Old unused files and expired Bin entries stay until it runs again.", kind.start);
    await ill({ claimed: 900, ran: 960 }, /^It has stopped\. Last run: \d{1,2} [A-Z][a-z]{2,3} \d{4}\. /, kind.start);
    // It was set up, and nothing came of it: to set it up again is no way out. Only deploy.sh writes this note.
    if (kind.env.K_SERVICE) {
      const job = /^Open Cloud Scheduler in the Google Cloud console and look at the job phd-engineer-housekeeping: .*, another computer can start it: deploy\/README\.md, "The daily clean-up without Cloud Scheduler"\.$/;
      await ill({ claimed: 900, ran: 144, scheduled: 75 }, "It has stopped. Last run: 6 days ago. Its daily start was set up 3 days ago, and no run followed. Old unused files and expired Bin entries stay until it runs again.", job);
      await ill({ claimed: 900, scheduled: 75 }, "It has never run, although the first nights are over. Its daily start was set up 3 days ago, and no run followed. Old unused files and expired Bin entries stay until it runs.", job);
      await ill({ claimed: 900, ran: 75, scheduled: 800 }, "It has stopped. Last run: 3 days ago. Old unused files and expired Bin entries stay until it runs again.", kind.start);
    }
    // A job that was set up again mends nothing in a part that fails.
    for (const o of [{}, { scheduled: 0 }]) await ill({ claimed: 900, ran: 5, since: 77, fault: "the storage did not answer\nat line 3", ...o }, "It runs, but a part of it has not worked for 3 days: the storage did not answer", kind.log);
    // The oldest workspaces have an owner and no claim.
    await docs.set("users", "u1", { id: "u1", email: "owner@example.com", name: "Asha", role: "owner", createdAt: hoursAgo(900) });
    await ill({}, /^It has never run, /, kind.start);
    await docs.delete("users", "u1");
  });
}

test("Cloud Run: only the script's own call notes that the daily clean-up was set up, and a note that cannot be written spoils nothing (#card1921)", async () => {
  const docs = await begin(KINDS["Cloud Run"]), noted = () => docs.get<{ at: string }>(SETTINGS, "housekeeping-scheduled");
  const call = async (query: string, secret = COMMON.PHD_CRON_SECRET) => (await cronSetup(new Request(`${ADDRESS}/api/cron/setup${query}`, { method: "POST", headers: { ...PROXIED, authorization: `Bearer ${secret}` } }))).status;
  assert.equal(await call(""), 200);
  assert.equal(await call("?scheduled=0"), 200);
  assert.equal(await call("?scheduled=1", "wrong"), 401);
  assert.equal(await noted(), null);
  const set = docs.set.bind(docs);
  docs.set = (async (coll: string, id: string, data: Record<string, unknown>) => { if (id === "housekeeping-scheduled") throw new Error("the database did not answer"); return set(coll, id, data); }) as typeof docs.set;
  assert.equal(await call("?scheduled=1"), 200, "the check says what is wrong with the database, not this");
  assert.equal(await noted(), null);
  docs.set = set as typeof docs.set;
  const before = new Date().toISOString();
  assert.equal(await call("?scheduled=1"), 200);
  assert.ok((await noted())!.at >= before);
});

test("Cloud Run: a deploy on every day does not hide that the clean-up never runs (#card1921)", async () => {
  const docs = await begin(KINDS["Cloud Run"]), day = 24 * 3600_000, start = Date.now();
  for (const id of ["housekeeping", "restored", "housekeeping-scheduled"]) await docs.delete(SETTINGS, id);
  const deployed = async (at: number) => { await noteScheduled(at); return (await cleanupCheck(at + 1000)).state; };
  const ran = (at: number) => docs.set(SETTINGS, "housekeeping", { attachments: { deleted: 0, bytes: 0 }, bin: { purged: 0, objects: 0 }, at: new Date(at).toISOString() });
  const states: string[] = [];
  for (let d = 0; d < 6; d++) states.push(await deployed(start + d * day));
  assert.deepEqual(states, ["ok", "ok", "ok", "warn", "warn", "warn"], "two nights are given once, from the first deploy on");
  // A run came, and then the runs stopped: the next deploy is a new beginning.
  await ran(start + 6 * day);
  assert.equal(await deployed(start + 7 * day), "ok");
  assert.equal((await cleanupCheck(start + 10 * day)).state, "warn", "three days after that deploy, and no run");
  // So is a backup that was loaded here: it may bring the note of the old server.
  await docs.set(SETTINGS, "restored", { mark: "m", at: new Date(start + 11 * day).toISOString() });
  assert.equal(await deployed(start + 12 * day), "ok");
  assert.equal((await docs.get<{ at: string }>(SETTINGS, "housekeeping-scheduled"))!.at, new Date(start + 12 * day).toISOString());
  await docs.delete(SETTINGS, "restored");
});

test("no line says in which folder the server keeps its files (#card1918, #card2011)", async () => {
  const kind = KINDS["a Mac"];
  writeFileSync(path.join(dir, "a-file"), "");
  const docs = await begin(kind, { env: { PHD_OBJECTS_DIR: path.join(dir, "a-file", "objects") } });
  const error = `EACCES: permission denied, unlink '${path.join(dir, "objects", "rich", "x.png")}'`, part = { deleted: 0, bytes: 0 };
  // Google's library puts no quotes around the place of its key file.
  const google = "The file at /run/phd/google-credentials.json does not exist, or it is not a file. ENOENT: no such file or directory, lstat '/run'";
  await docs.set(SETTINGS, "housekeeping", { at: hoursAgo(5), attachments: { ...part, error, since: hoursAgo(77) }, bin: { purged: 0, objects: 0, error: google, since: hoursAgo(5) }, skills: null });
  const checks = loud((await ask(kind)).checks);
  assert.deepEqual(checks.map((c) => c.id), ["bucket", "cron"]);
  assert.match(line(checks, "bucket").detail, /^Could not write to the files folder: E[A-Z]+: .* '[^/']+'$/);
  assert.match(line(checks, "cron").detail, /for 3 days: EACCES: permission denied, unlink 'x\.png'$/);
  // GET /api/files/settings gives this report to every member.
  const report = await lastHousekeeping();
  assert.ok(!JSON.stringify([checks, report]).includes(dir));
  assert.equal(report!.bin.error, "The file at google-credentials.json does not exist, or it is not a file. ENOENT: no such file or directory, lstat 'run'");

  // The dashboard went back to an older release. This text is the app's own, and a folder's name can have a space in it.
  const newer = path.join(dir, "Application Support", "newer.sqlite");
  mkdirSync(path.dirname(newer));
  const file = await openSqlite(newer);
  file.run("UPDATE meta SET value = '99' WHERE key = 'schema'");
  file.close();
  process.env.PHD_SQLITE_FILE = newer;
  resetConfigCache(); resetStores();
  try { assert.match(line((await ask(kind)).checks, "db").detail, /^Could not reach the SQLite file newer\.sqlite: 'newer\.sqlite' was written by a newer version of the dashboard \(schema 99; /); }
  finally { delete process.env.PHD_SQLITE_FILE; resetConfigCache(); resetStores(); }

  const whole = ["No such object: gs://phd-test/drive/a/b.png", "The address https://storage.example.com/a/b and/or (gs://phd-test/a) did not answer.", 'PHD_DATABASE_URL looks like "postgresql:///phd?host=/opt/phd/run".'];
  for (const [said, shown] of [
    ["ENOTEMPTY: directory not empty, rename '/opt/phd/data/objects/a b' -> '/opt/phd/data/objects/c/'", "ENOTEMPTY: directory not empty, rename 'a b' -> 'c'"],
    ["EPERM: operation not permitted, open 'D:\\\\phd\\\\data\\\\x.png'", "EPERM: operation not permitted, open 'x.png'"],
    ["no answer from 'https://storage.example.com/a'\nat line 3", "no answer from 'https://storage.example.com/a'"],
    ["", "Error"],
    // A long text is cut before it is stored (skills/gc.ts), here in the middle of a path.
    ["EACCES: permission denied, unlink '/opt/phd/data/objects/skills/a b", "EACCES: permission denied, unlink 'a b"],
    // The Mac's own PostgreSQL is asked through a file, and Node names it without quotes.
    ["connect ENOENT /opt/phd/run/.s.PGSQL.5432", "connect ENOENT .s.PGSQL.5432"],
    ["could not read (/opt/phd/secrets/key.json) or D:\\phd\\key.json", "could not read (key.json) or key.json"],
    ...whole.map((text) => [text, text]),
  ]) assert.equal(faultLine(new Error(said)), shown);
  assert.equal(faultLine(undefined), "undefined");
});

test("files on a disk: one that is away and files of another user are named, with a way out that fits the server (#card2005)", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, async () => {
  const mac = KINDS["a Mac"], backups = path.join(dir, "backups"), old = path.join(dir, "objects", "drive", "abc");
  const toDisk = /^If it is on an external disk, connect the disk: sudo \/opt\/phd\/bin\/phdctl status names one .* bash deploy\/macmini\/setup\.sh again\./;
  mkdirSync(old, { recursive: true });
  writeFileSync(path.join(old, "1"), "a file from before");
  await begin(mac);
  assert.deepEqual(loud((await ask(mac)).checks), []);

  // The setup copied them while macOS ignored the owners of the disk. A new file was stored well there, and the line said Working.
  const closed = async (kind: Kind) => { chmodSync(old, 0); try { return loud((await ask(kind)).checks); } finally { chmodSync(old, 0o700); } };
  const [files, ...more] = await closed(mac);
  assert.deepEqual([files.id, files.state, more], ["bucket", "fail", []]);
  assert.equal(files.detail, "A new file was stored, but one that was there before could not be opened: EACCES: permission denied, scandir 'abc'");
  assert.match(files.fix!, toDisk);

  renameSync(backups, `${backups}.away`);
  try {
    const [copies, ...others] = loud((await ask(mac)).checks);
    assert.deepEqual([copies.id, copies.state, copies.detail, others], ["backup", "warn", "The folder with the backups is not there.", []]);
    assert.match(copies.fix!, toDisk);
  } finally { renameSync(`${backups}.away`, backups); }

  const rented: Kind = { ...KINDS["a rented server"], env: { PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_DISK_DURABLE: "1" } };
  await begin(rented);
  const [there] = await closed(rented);
  assert.match(there.fix!, /^Check that the data folder \(PHD_DATA_DIR\) exists, that the user the dashboard runs as may read and write everything in it/);
  assert.doesNotMatch(there.fix!, rented.elsewhere);
  rmSync(path.join(dir, "objects", "drive"), { recursive: true });
});

test("a Mac whose PostgreSQL does not answer: its own server and log, or the other server, whichever the dashboard uses", async () => {
  // Port 1 on this computer answers nobody.
  const kind = { ...KINDS["a Mac"], env: { ...KINDS["a Mac"].env, PHD_DB_BACKEND: "postgres", PHD_DATABASE_URL: "postgresql://phd@127.0.0.1:1/phd" } };
  const away = async (env: Record<string, string>) => {
    for (const name of OURS) delete process.env[name];
    Object.assign(process.env, COMMON, kind.env, env);
    resetConfigCache(); resetStores(); forgetSignInSettings();
    const c = line((await ask(kind)).checks, "db");
    assert.equal(c.state, "fail");
    return c.fix;
  };
  const start = "Check that the PostgreSQL server is running and that PHD_DATABASE_URL points at it.";
  assert.equal(await away({}), `${start} On the Mac mini: sudo /opt/phd/bin/phdctl status, then sudo /opt/phd/bin/phdctl logs postgres.`);
  assert.equal(await away({ PHD_DATABASE_ELSEWHERE: "1" }), `${start} It is not on this Mac: look where it runs, and whether it lets this Mac in.`);
});

test("a missing database index: the deploy again on Cloud Run, only its step that makes indexes elsewhere", async () => {
  const fixes: Record<string, string> = {};
  for (const name of ["Cloud Run", "a rented server"]) {
    await begin(KINDS[name]);
    indexed = noIndex;
    const missing = await ask(KINDS[name]);
    assert.ok(missing.indexes.missing!.length > 0, name);
    assert.deepEqual(loud(missing.checks).map((c) => c.id), ["indexes"], name);
    fixes[name] = line(missing.checks, "indexes").fix!;
    // And when Firestore does not answer the question at all.
    indexed = noAnswer;
    const away = line((await ask(KINDS[name])).checks, "indexes");
    assert.deepEqual([away.state, away.fix], ["warn", "Open this page again in a few minutes."], name);
  }
  assert.deepEqual(fixes, {
    "Cloud Run": "A new index takes a few minutes to build. If this persists: Run ./deploy/deploy.sh again — it is safe to repeat and creates only what is missing.",
    "a rented server": "A new index takes a few minutes to build. If this persists: On a computer with the gcloud command, run PHD_FIRESTORE_PREFIX=phd ./deploy/deploy.sh provision --project demo-phd --region YOUR_REGION --database \"(default)\". It is safe to repeat and creates only what is missing.",
  });
});

test("two checks at the same moment both find the missing indexes, and the line is good again once they are built (#card2011)", async () => {
  const kind = KINDS["a rented server"];
  await begin(kind);
  // The page is open in two windows. The first check has asked all but its last question when the second one begins to ask.
  const gate = () => { let open = () => {}; return { until: new Promise<void>((yes) => { open = yes; }), open: () => open() }; };
  const second = gate(), firstDone = gate();
  let asked = 0;
  indexed = async (filters) => {
    if (++asked > 5) { second.open(); await firstDone.until; }
    else if (filters.startsWith("userId")) await second.until;
    return /^(project_id|deviceId),/.test(filters) ? noIndex() : null;   // one of the log and one of the sessions: each store has a record of its own
  };
  try {
    const first = ask(kind);
    while (asked < 5) await new Promise((r) => setImmediate(r));
    const next = ask(kind), one = await first;
    firstDone.open();
    for (const s of [one, await next]) {
      assert.equal(line(s.checks, "indexes").state, "warn", line(s.checks, "indexes").detail);
      assert.deepEqual(s.indexes.missing!.map((m) => /\(.+\)$/.exec(m)![0]), ["(project_id, created_at desc)", "(deviceId asc, lastActivityAt desc)"]);
    }
  } finally { second.open(); firstDone.open(); }
  indexed = () => null;
  const built = await ask(kind);
  assert.deepEqual([line(built.checks, "indexes").detail, built.indexes.missing], ["All 5 composite indexes answer.", []]);
});

test("two checks at the same moment each have files of their own in the storage (#card2011)", async (t) => {
  // Named by the time, both had the same ones. One check deleted what the other was about to read, and the page said that the storage is
  // failing, or that an open bucket is private.
  const kind = KINDS["a rented server"];
  await begin(kind);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const from = s3.log.length;
  for (const s of await Promise.all([ask(kind), ask(kind)])) assert.deepEqual(loud(s.checks), []);
  const names = s3.log.slice(from).filter((r) => r.method === "PUT" && r.key.startsWith(".selfcheck-") && !r.key.endsWith(".anonymous")).map((r) => r.key);
  assert.deepEqual([names.length, new Set(names).size], [4, 4], names.join(" "));
});

test("how many indexes are missing is known only when somebody could ask, and what was refused before the questions broke off is kept (#card2011)", async () => {
  // The panel said "0 missing" beside a database that nobody could ask.
  const kind = KINDS["a rented server"];
  await begin(kind);
  indexed = noAnswer;
  assert.equal((await ask(kind)).indexes.missing, null);
  indexed = (filters) => (filters.startsWith("project_id") ? noIndex() : new Promise((yes) => { setImmediate(() => yes(noAnswer())); }));
  const half = await ask(kind);
  assert.match(line(half.checks, "indexes").detail, /^Could not check the indexes: Firestore could not query \w+ \(UNAVAILABLE\): /);
  assert.deepEqual(half.indexes.missing!.map((m) => /\(.+\)$/.exec(m)![0]), ["(project_id, created_at desc)"]);
  indexed = () => null;
  (await getStore()).ping = async () => { throw Object.assign(new Error("7 PERMISSION_DENIED: Missing or insufficient permissions."), { code: 7 }); };
  const shut = await ask(kind);
  assert.deepEqual([line(shut.checks, "db").state, line(shut.checks, "indexes"), shut.indexes.missing], ["fail", undefined, null]);
});
