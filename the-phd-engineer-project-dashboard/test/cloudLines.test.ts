import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
interface Kind { env: Record<string, string>; asks: Record<string, string>; code: RegExp; elsewhere: RegExp }
const KINDS: Record<string, Kind> = {
  "Cloud Run": {
    env: { K_SERVICE: "phd-engineer", PHD_DB_BACKEND: "firestore", PHD_GCS_BUCKET: "phd-test", STORAGE_EMULATOR_HOST: gcs.address },
    asks: PROXIED, code: /enter the setup code the deploy script printed\.$/, elsewhere: /phdctl|macmini|restart/,
  },
  "a Mac": {
    env: { PHD_PLATFORM: "macmini", PHD_DB_BACKEND: "sqlite", PHD_OBJECTS_BACKEND: "fs", PHD_DISK_DURABLE: "1", PHD_BACKUP_DIR: path.join(dir, "backups") },
    // `phdctl check` asks on the Mac itself. Next adds the two last headers to a request that has neither (next/dist/server/base-server.js).
    asks: { host: "127.0.0.1:4319", "x-forwarded-host": "127.0.0.1:4319", "x-forwarded-for": "127.0.0.1" },
    code: /sudo \/opt\/phd\/bin\/phdctl setup-code\.$/, elsewhere: /deploy\/deploy\.sh/,
  },
  "a rented server": {
    env: { PHD_DB_BACKEND: "firestore", PHD_S3_BUCKET: S3_BUCKET, PHD_S3_ENDPOINT: s3.endpoint, AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey },
    // The whole deploy would put a second dashboard on Cloud Run. Its step `provision` starts no service.
    asks: PROXIED, code: /enter the setup code you set as PHD_SETUP_CODE\.$/, elsewhere: /phdctl|macmini|deploy\/deploy\.sh (?!provision )/,
  },
};
const OURS = [...new Set([...Object.keys(COMMON), ...Object.values(KINDS).flatMap((k) => Object.keys(k.env))])];
for (const name of [...OURS, "PHD_S3_PREFIX", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "PHD_GCS_PREFIX", "PHD_FIRESTORE_PREFIX", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_IDENTITY", "PHD_CLIENT_IP_HEADER", "PHD_SQLITE_FILE", "PHD_SETUP_CODE"]) delete process.env[name];

const { getDocStore, resetStores } = await import("../src/lib/store");
const { SETTINGS } = await import("../src/lib/store/collections");
const { resetConfigCache } = await import("../src/lib/config");
const { forgetSignInSettings } = await import("../src/lib/auth/signInSettings");
const { cloudStatus } = await import("../src/lib/cloudStatus");
type Line = Awaited<ReturnType<typeof cloudStatus>>["checks"][number];

test.after(async () => { await gcs.close(); await s3.close(); resetStores(); rmSync(dir, { recursive: true, force: true }); });
afterEach(() => { gcs.before = null; s3.before = null; });

/** A server of this kind whose workspace has an owner. `owned: false`: nobody claimed it yet. */
async function begin(kind: Kind, { owned = true, without = [] as string[], env = {} as Record<string, string> } = {}) {
  for (const name of OURS) delete process.env[name];
  Object.assign(process.env, COMMON, kind.env, env);
  for (const name of without) delete process.env[name];
  resetConfigCache(); resetStores();
  if (kind.env.PHD_DB_BACKEND === "firestore") standInForFirestore();
  const docs = await getDocStore();
  if (owned) await docs.set(SETTINGS, "claim", { by: "owner@example.com", at: "2026-12-29T00:00:00.000Z" });
  else await docs.delete(SETTINGS, "claim");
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

  test(`${name}: an address that is only half of one is a failure, because nobody who is signed out gets a page`, async () => {
    for (const [typed, state] of [["phd.example.com", "fail"], ["phd.example.com:4319", "fail"], ["https//phd.example.com", "fail"], ["http://192.0.2.10:4319", "ok"], [`${ADDRESS}/`, "ok"]] as const) {
      await begin(kind, { env: { PHD_PUBLIC_URL: typed } });
      const c = line((await ask(kind)).checks, "url");
      assert.equal(c.state, state, typed);
      if (state === "fail") assert.match(c.fix!, /^Set PHD_PUBLIC_URL to the address people use, with https:\/\/ in front\. /);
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
    assert.deepEqual(found.map((c) => c.id), [...(kind.env.PHD_DB_BACKEND === "firestore" ? ["indexes"] : []), "owner", "providers"]);
    for (const c of found) assert.deepEqual([c.state, c.fix], ["warn", "Open this page again in a few minutes."], c.label);
    assert.equal(line(found, "owner").detail, "Could not read whether the workspace has an owner.");
  });
}

test("a missing database index: the deploy again on Cloud Run, only its step that makes indexes elsewhere", async () => {
  // Firestore refuses a query that filters on one field and sorts by another until its index is there. The stand-in knows no indexes.
  type Query = { q: { where?: unknown[][]; order?: unknown }; get(moment?: unknown): Promise<unknown> };
  const proto = (standInForFirestore().collection("x") as unknown as { constructor: { prototype: Query } }).constructor.prototype, get = proto.get;
  const fixes: Record<string, string> = {};
  let refuse: (q: Query["q"]) => Error | null = () => null;
  proto.get = function (this: Query, moment) { const no = refuse(this.q); return no ? Promise.reject(no) : get.call(this, moment); };
  try {
    for (const name of ["Cloud Run", "a rented server"]) {
      await begin(KINDS[name]);
      refuse = ({ where = [], order }) => (where.length && order ? Object.assign(new Error("9 FAILED_PRECONDITION: The query requires an index."), { code: 9 }) : null);
      const missing = await ask(KINDS[name]);
      assert.ok(missing.indexes.missing.length > 0, name);
      assert.deepEqual(loud(missing.checks).map((c) => c.id), ["indexes"], name);
      fixes[name] = line(missing.checks, "indexes").fix!;
      // And when Firestore does not answer the question at all.
      refuse = ({ where = [], order }) => (where.length && order ? Object.assign(new Error("14 UNAVAILABLE: The service is currently unavailable."), { code: 14 }) : null);
      const away = line((await ask(KINDS[name])).checks, "indexes");
      assert.deepEqual([away.state, away.fix], ["warn", "Open this page again in a few minutes."], name);
    }
  } finally { proto.get = get; }
  assert.deepEqual(fixes, {
    "Cloud Run": "A new index takes a few minutes to build. If this persists: Run ./deploy/deploy.sh again — it is safe to repeat and creates only what is missing.",
    "a rented server": "A new index takes a few minutes to build. If this persists: On a computer with the gcloud command, run ./deploy/deploy.sh provision --project demo-phd --region YOUR_REGION. It is safe to repeat and creates only what is missing.",
  });
});
