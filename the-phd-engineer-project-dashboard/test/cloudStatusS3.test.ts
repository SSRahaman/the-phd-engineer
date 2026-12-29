import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeS3 } from "./fakeS3";

/*
  Settings -> Cloud, when the files are in an S3 bucket (Amazon, Utho, MinIO).
  >>> WHY a test of its own: before the S3 adapter, "not Cloud Storage" meant "the local folder".
  With that reading a hosted app on S3 would call its own storage a failure ("files are on the
  container's disk") and stop its deploy. deploy.test.ts covers the other two kinds of storage.
  The access key is random bytes made here; the bucket is the stand-in server of fakeS3.ts.
*/
const key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
const BUCKET = `phd-status-${randomBytes(5).toString("hex")}`;
const fake = await startFakeS3({ buckets: [BUCKET], ...key });

process.env.PHD_DB_BACKEND = "memory";
const dataDir = mkdtempSync(path.join(os.tmpdir(), "phd-status-s3-"));
process.env.PHD_DATA_DIR = dataDir;
process.env.PHD_SECRET = "test-secret-for-status";
process.env.PHD_MODE = "local";
process.env.PHD_S3_BUCKET = BUCKET;
process.env.PHD_S3_ENDPOINT = fake.endpoint;
process.env.AWS_ACCESS_KEY_ID = key.accessKeyId;
process.env.AWS_SECRET_ACCESS_KEY = key.secretAccessKey;
for (const name of ["PHD_GCS_BUCKET", "PHD_OBJECTS_BACKEND", "PHD_S3_PREFIX", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_CRON_SECRET", "STORAGE_EMULATOR_HOST"]) delete process.env[name];

const { BUCKET_LAYOUT } = await import("../src/lib/store/bucketLayout");
const { resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { cloudStatus, privacyCheck, signingCheck } = await import("../src/lib/cloudStatus");

const byId = (s: Awaited<ReturnType<typeof cloudStatus>>) => Object.fromEntries(s.checks.map((c) => [c.id, c]));

test("the self-check on an S3 bucket: writes for real, creates the folders, says big files go straight there, and shows no key", async () => {
  const before = await cloudStatus();
  assert.equal(byId(before).bucket.state, "ok", byId(before).bucket.detail);
  assert.match(byId(before).bucket.detail, new RegExp(`^Wrote, read and deleted a file in the S3 bucket ${BUCKET} at http://127\\.0\\.0\\.1:\\d+ in \\d+ ms\\.$`));
  assert.deepEqual(before.bucket, { backend: "s3", name: BUCKET, prefix: null, folders: BUCKET_LAYOUT.map((f) => ({ ...f, present: false })) });
  assert.equal(byId(before).folders.state, "ok", "a folder that nobody used yet is no warning (cloudFolders.test.ts)");
  assert.equal(byId(before).signing.state, "ok");
  assert.equal(fake.objects(BUCKET).size, 0, "the probe was deleted, and signing an address wrote nothing");

  const repaired = await cloudStatus({ repair: true });
  assert.ok(repaired.bucket.folders.every((f) => f.present || f.emptied));
  assert.equal(fake.objects(BUCKET).size, BUCKET_LAYOUT.filter((f) => !f.emptied).length, "one marker for each folder that is not cleared");
  assert.equal(byId(await cloudStatus()).folders.state, "ok");

  const all = JSON.stringify([before, repaired]);
  assert.ok(!all.includes(key.secretAccessKey) && !all.includes(key.accessKeyId) && !all.includes("X-Amz-Signature"), "no key and no signed address in the answer");
});

test("a hosted app on an S3 bucket does not call its own storage a failure", async () => {
  process.env.PHD_MODE = "hosted";
  resetConfigCache(); resetStores();
  try {
    const hosted = await cloudStatus();
    const bucket = hosted.checks.find((c) => c.id === "bucket")!;
    assert.equal(bucket.state, "ok", bucket.detail);
  } finally { process.env.PHD_MODE = "local"; resetConfigCache(); resetStores(); }
});

test("an S3 bucket that cannot be written to says what to check, in S3's terms", async () => {
  const good = process.env.AWS_SECRET_ACCESS_KEY;
  process.env.AWS_SECRET_ACCESS_KEY = randomBytes(30).toString("base64");
  try {
    const status = await cloudStatus();
    const bucket = status.checks.find((c) => c.id === "bucket")!;
    assert.equal(bucket.state, "fail");
    assert.match(bucket.detail, new RegExp(`^Could not write to the bucket ${BUCKET}: .*access key was not accepted`));
    assert.match(bucket.fix ?? "", /PHD_S3_BUCKET, PHD_S3_REGION, and PHD_S3_ENDPOINT .* deploy\/CLOUDS\.md/);
    assert.equal(status.ok, false);
    assert.equal(status.checks.some((c) => c.id === "signing" || c.id === "folders" || c.id === "privacy"), false, "nothing further is asked of a bucket that refused the first write");
    assert.ok(!JSON.stringify(status).includes(process.env.AWS_SECRET_ACCESS_KEY!));
  } finally { process.env.AWS_SECRET_ACCESS_KEY = good; }
});

/*
  >>> WHY (20 Dec 2026): on Cloud Storage the deploy refuses a bucket that does not prevent public
  access. An S3 bucket has no setting the deploy can read, and Utho's panel offers Public and Upload
  beside Private. A public bucket serves every file to anyone, while the app looks perfectly well.
*/
test("a private S3 bucket says so; one its panel opened to the public FAILS the self-check and names what a stranger can do", async () => {
  const closed = { read: false, list: false, write: false };
  const ask = async () => { const s = await cloudStatus(); return { s, privacy: s.checks.find((c) => c.id === "privacy")! }; };
  const probes = () => [...fake.objects(BUCKET).keys()].filter((k) => k.startsWith(".selfcheck"));

  const priv = await ask();
  assert.equal(priv.privacy.state, "ok", priv.privacy.detail);
  assert.equal(priv.privacy.detail, `Without the access key nobody can list the bucket ${BUCKET}, or read or store a file at its top level (asked with no key, as a stranger would). A rule of the storage that opens only one folder is not seen here.`);
  assert.equal(priv.s.ok, true);
  assert.deepEqual(probes(), []);

  const cases: Array<[Partial<typeof closed>, RegExp]> = [
    [{ read: true }, /without any key, anyone can read a file\. /],
    [{ list: true }, /without any key, anyone can list the files\. /],
    [{ write: true }, /without any key, anyone can store files\. /],
    [{ read: true, list: true, write: true }, /without any key, anyone can read a file, list the files, store files\. /],
  ];
  for (const [open, said] of cases) {
    Object.assign(fake.open, closed, open);
    try {
      const { s, privacy } = await ask();
      assert.equal(privacy.state, "fail", JSON.stringify(open));
      assert.match(privacy.detail, new RegExp(`^The bucket ${BUCKET} is open to everyone on the internet: `));
      assert.match(privacy.detail, said);
      assert.match(privacy.fix ?? "", /Set the bucket's access to Private/);
      assert.equal(s.ok, false, "a deploy onto a public bucket stops in the terminal");
      assert.deepEqual(probes(), [], "no probe is left behind — the stranger's write that got through was deleted");
    } finally { Object.assign(fake.open, closed); }
  }
  assert.equal((await ask()).privacy.state, "ok", "closed again, it says private again");
});

test("a 200 is not access: a gateway that shows every stranger its own page is still a private bucket", async () => {
  fake.anonymousPage = "<html><body>Please sign in</body></html>";
  try {
    const status = await cloudStatus();
    const privacy = status.checks.find((c) => c.id === "privacy")!;
    assert.equal(privacy.state, "ok", privacy.detail);
    assert.equal(status.ok, true);
    assert.deepEqual([...fake.objects(BUCKET).keys()].filter((k) => k.startsWith(".selfcheck")), [], "nothing was stored by the stranger's request");
  } finally { fake.anonymousPage = null; }
});

test("a stranger's write that cannot be cleaned up is still reported: a failed delete does not turn 'open' into 'could not tell'", async () => {
  fake.open.write = true;
  fake.before = (req) => (req.method === "DELETE" && req.key.endsWith(".anonymous") ? { status: 500, code: "InternalError" } : undefined);
  try {
    const privacy = (await cloudStatus()).checks.find((c) => c.id === "privacy")!;
    assert.equal(privacy.state, "fail", privacy.detail);
    assert.match(privacy.detail, /anyone can store files/);
  } finally {
    fake.before = null; fake.open.write = false;
    for (const k of [...fake.objects(BUCKET).keys()]) if (k.startsWith(".selfcheck")) fake.objects(BUCKET).delete(k);
  }
});

/*
  >>> WHY (#card1920): only a dropped connection counted as "could not tell". A public bucket that answered 503 or 429 at that
  moment read as "nobody can read, list or store files", and a deploy with it went on. So did one whose answer broke off.
*/
test("a busy or broken storage is never called private; one short outage settles itself; and what was found open is said all the same", async () => {
  const closed = { read: false, list: false, write: false };
  const probes = () => [...fake.objects(BUCKET).keys()].filter((k) => k.startsWith(".selfcheck"));
  // Without the second and third try, which only take time here. The page asks with them (below).
  const { S3ObjectStore } = await import("../src/lib/store/s3Objects");
  const bucket = new S3ObjectStore({ bucket: BUCKET, region: fake.region, endpoint: fake.endpoint, credentials: async () => key, retries: 0 });
  const ask = async () => (await privacyCheck(bucket, BUCKET))!;
  try {
    for (const open of [closed, { ...closed, read: true, list: true }]) {
      Object.assign(fake.open, open);
      for (const [status, code] of [[503, "SlowDown"], [500, "InternalError"], [429, "TooManyRequests"]] as const) {
        fake.beforeStranger = () => ({ status, code });
        const line = await ask();
        assert.equal(line.state, "warn", `${status}: ${line.detail}`);
        assert.match(line.detail, new RegExp(`^Could not check whether the bucket ${BUCKET} is private: .*HTTP ${status}, ${code}`));
        assert.match(line.fix ?? "", /in the storage provider's panel/);
      }
      fake.beforeStranger = () => "cut";
      const half = await ask();
      assert.equal(half.state, "warn", half.detail); assert.match(half.detail, / is private: S3 storage \([^)]*\) could not ask without a key what the bucket allows: [^.]+\.$/);
    }
    // One full stop at the end, whether the service gave a reason, a reason with its own, or none.
    for (const message of ["Please reduce your request rate.", "Please reduce your request rate", undefined]) {
      fake.beforeStranger = () => ({ status: 429, code: "SlowDown", message });
      assert.match((await ask()).detail, message ? /\(HTTP 429, SlowDown\): Please reduce your request rate\.$/ : /[^.]\.$/);
    }
    // The listing fails, and reading was possible: the finding stands.
    Object.assign(fake.open, closed, { read: true });
    fake.beforeStranger = (req) => (req.key ? undefined : { status: 503, code: "SlowDown" });
    const found = await ask();
    assert.equal(found.state, "fail"); assert.match(found.detail, /anyone can read a file\. /);
    // The service stored the byte and answered with an error: it is found, said and taken away.
    Object.assign(fake.open, closed);
    fake.beforeStranger = (req) => {
      if (req.method !== "PUT") return undefined;
      fake.objects(BUCKET).set(req.key, { body: Buffer.from("x"), contentType: "text/plain", meta: {}, modified: Date.now(), etag: '"x"' });
      return { status: 500, code: "InternalError" };
    };
    const stored = await ask();
    assert.equal(stored.state, "fail"); assert.match(stored.detail, /anyone can store files\. /);
    assert.deepEqual(probes(), [], "no probe is left behind");
    // One outage answer, then the service is well again: the page asks once more by itself, and nobody has to come back.
    let left = 1;
    fake.beforeStranger = () => (left-- > 0 ? { status: 503, code: "SlowDown" } : undefined);
    assert.equal((await cloudStatus()).checks.find((c) => c.id === "privacy")!.state, "ok");
    assert.ok(left < 0, "it was asked again");
  } finally { fake.beforeStranger = null; Object.assign(fake.open, closed); }
});

/*
  >>> WHY: the page waits 30 seconds for all of its lines. Three questions with three tries of ten seconds each took 92, and it
  showed none. The limit here is short; that one limit covers all three is what counts, so three of them do not fit under the bound.
*/
test("a storage that never answers a stranger holds the page up once, not once for each question and each try", async () => {
  const { S3ObjectStore } = await import("../src/lib/store/s3Objects");
  const bucket = new S3ObjectStore({ bucket: BUCKET, region: fake.region, endpoint: fake.endpoint, credentials: async () => key, strangerMs: 700 });
  try {
    for (const how of ["silent", "stuck"] as const) {
      fake.beforeStranger = () => how;
      const from = performance.now(), line = (await privacyCheck(bucket, BUCKET))!;
      assert.ok(performance.now() - from < 1400, `${how}: ${Math.round(performance.now() - from)} ms`);
      assert.equal(line.state, "warn", how); assert.match(line.detail, /what the bucket allows: no answer in time\.$/);
    }
  } finally { fake.beforeStranger = null; }
  // The limit that production uses leaves time for the calls with the key around it, also on a slow storage (cloudSlow.test.ts).
  assert.equal((new S3ObjectStore({ bucket: BUCKET, region: fake.region, endpoint: fake.endpoint }) as unknown as { strangerMs: number }).strangerMs, 5_000);
});

/*
  >>> WHY: a firewall that drops what is sent to the storage gives no error. The first write waited nine minutes, and the page, which
  waits half a minute, had no line at all. Tried on a real server that was frozen (SeaweedFS), then written down here.
*/
test("a storage that answers nobody is named after 15 seconds, and the page keeps its other lines", async (t) => {
  let asked = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  fake.before = () => { asked++; return new Promise(() => {}); };
  try {
    const page = cloudStatus();
    while (!asked) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(15_000);
    const checks = byId(await page);
    assert.deepEqual([checks.bucket.state, checks.bucket.detail], ["fail", `Could not write to the bucket ${BUCKET}: no answer within 15 seconds.`]);
    assert.match(checks.bucket.fix ?? "", /PHD_S3_ENDPOINT/);
    assert.deepEqual([checks.folders, checks.signing, checks.privacy], [undefined, undefined, undefined], "what is behind it is not asked");
    assert.equal(asked, 1);
    assert.ok(checks.db, "the other lines are there");
  } finally { fake.before = null; }
});

test("a stranger's file that the key may not look at is found in the listing, said, and taken away", async () => {
  const probes = () => [...fake.objects(BUCKET).keys()].filter((k) => k.startsWith(".selfcheck"));
  fake.open.write = true;
  fake.before = (req) => (req.method === "HEAD" && req.key.endsWith(".anonymous") ? { status: 403, code: "AccessDenied" } : undefined);
  try {
    const privacy = (await cloudStatus()).checks.find((c) => c.id === "privacy")!;
    assert.equal(privacy.state, "fail", privacy.detail); assert.match(privacy.detail, /anyone can store files\. /);
    assert.deepEqual(probes(), []);
  } finally { fake.before = null; fake.open.write = false; for (const k of probes()) fake.objects(BUCKET).delete(k); }
});

test("when the bucket cannot be asked the line says so, and it is never shown as private; where nobody asks, there is no line", async () => {
  let deleted = 0;
  const store = (answer: () => Promise<{ read: boolean; list: boolean; write: boolean } | null>) =>
    ({ put: async () => {}, delete: async () => { deleted++; }, publicAccess: answer });
  const unknown = await privacyCheck(store(async () => { throw new Error("fetch failed"); }), "b");
  assert.equal(unknown?.state, "warn");
  assert.match(unknown?.detail ?? "", /^Could not check whether the bucket b is private: fetch failed$/);
  assert.equal(deleted, 1, "the probe is deleted even when asking failed");
  // A folder on this machine and Cloud Storage answer null: the deploy checks those another way.
  assert.equal(await privacyCheck(store(async () => null), "b"), null);
});

test("signing on S3: asked even where a Cloud Storage emulator is set, and its fix names the access key", async () => {
  const store = (answer: () => Promise<{ url: string; headers: Record<string, string> } | null>) => ({ backend: "s3", signedPutUrl: answer });
  const can = await signingCheck(store(async () => ({ url: "https://bucket.invalid/x", headers: {} })), true);
  assert.equal(can?.state, "ok", "the emulator variable is about Cloud Storage only");
  // The rule that lets a browser send to the bucket is set by hand here (deploy/CLOUDS.md), and nobody looked at it.
  assert.match(can!.detail, /straight to the bucket when the bucket lets this dashboard's address send to it \(its CORS rule\), and through the app in parts when it does not/);
  const cannot = await signingCheck(store(async () => null), false);
  assert.equal(cannot?.state, "warn");
  assert.match(cannot!.fix ?? "", /AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(cannot!.fix ?? "", /deploy\.sh|IAM Credentials/);
});

test.after(async () => { await fake.close(); rmSync(dataDir, { recursive: true, force: true }); });
