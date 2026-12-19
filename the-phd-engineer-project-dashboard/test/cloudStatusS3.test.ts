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
const { cloudStatus, signingCheck } = await import("../src/lib/cloudStatus");

test("the self-check on an S3 bucket: writes for real, creates the folders, says big files go straight there, and shows no key", async () => {
  const before = await cloudStatus();
  const byId = (s: typeof before) => Object.fromEntries(s.checks.map((c) => [c.id, c]));
  assert.equal(byId(before).bucket.state, "ok", byId(before).bucket.detail);
  assert.match(byId(before).bucket.detail, new RegExp(`^Wrote, read and deleted a file in the S3 bucket ${BUCKET} at http://127\\.0\\.0\\.1:\\d+ in \\d+ ms\\.$`));
  assert.deepEqual(before.bucket, { backend: "s3", name: BUCKET, prefix: null, folders: BUCKET_LAYOUT.map((f) => ({ ...f, present: false })) });
  assert.equal(byId(before).folders.state, "warn", "nothing has been created yet");
  assert.equal(byId(before).signing.state, "ok");
  assert.equal(fake.objects(BUCKET).size, 0, "the probe was deleted, and signing an address wrote nothing");

  const repaired = await cloudStatus({ repair: true });
  assert.ok(repaired.bucket.folders.every((f) => f.present));
  assert.equal(fake.objects(BUCKET).size, BUCKET_LAYOUT.length, "one marker per folder");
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
    assert.equal(status.checks.some((c) => c.id === "signing" || c.id === "folders"), false, "nothing further is asked of a bucket that refused the first write");
    assert.ok(!JSON.stringify(status).includes(process.env.AWS_SECRET_ACCESS_KEY!));
  } finally { process.env.AWS_SECRET_ACCESS_KEY = good; }
});

test("signing on S3: asked even where a Cloud Storage emulator is set, and its fix names the access key", async () => {
  const store = (answer: () => Promise<{ url: string; headers: Record<string, string> } | null>) => ({ backend: "s3", signedPutUrl: answer });
  assert.equal((await signingCheck(store(async () => ({ url: "https://bucket.invalid/x", headers: {} })), true))?.state, "ok", "the emulator variable is about Cloud Storage only");
  const cannot = await signingCheck(store(async () => null), false);
  assert.equal(cannot?.state, "warn");
  assert.match(cannot!.fix ?? "", /AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(cannot!.fix ?? "", /deploy\.sh|IAM Credentials/);
});

test.after(async () => { await fake.close(); rmSync(dataDir, { recursive: true, force: true }); });
