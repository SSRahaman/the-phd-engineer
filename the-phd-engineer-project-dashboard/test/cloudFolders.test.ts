import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeGcs } from "./fakeGcs";
import { startFakeS3 } from "./fakeS3";

/*
  Settings -> Cloud, the line "Bucket folders", on both kinds of bucket: Cloud Storage and S3 (#card1917).

  >>> WHY: the owner saw "Needs attention: 2 of 13 folders have not been created yet" on a dashboard where nothing was wrong.
  One folder held files and had no marker. The other is cleared every day by the bucket's own rule, the marker too, so the
  warning came back a day after "Create folders". A warning that is no warning teaches people to skip the real ones.
*/
const key = { accessKeyId: `TEST${randomBytes(8).toString("hex").toUpperCase()}`, secretAccessKey: randomBytes(30).toString("base64") };
const S3_BUCKET = `phd-folders-${randomBytes(5).toString("hex")}`;
const s3 = await startFakeS3({ buckets: [S3_BUCKET], ...key });
const gcs = await startFakeGcs();

const dataDir = mkdtempSync(path.join(os.tmpdir(), "phd-folders-"));
Object.assign(process.env, { PHD_DB_BACKEND: "memory", PHD_DATA_DIR: dataDir, PHD_SECRET: "test-secret-for-folders", PHD_MODE: "local" });
const OURS = ["PHD_GCS_BUCKET", "STORAGE_EMULATOR_HOST", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"];
for (const name of [...OURS, "PHD_OBJECTS_BACKEND", "PHD_GCS_PREFIX", "PHD_S3_PREFIX", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "PHD_AUTH", "PHD_CRON_SECRET"]) delete process.env[name];

const { BUCKET_LAYOUT } = await import("../src/lib/store/bucketLayout");
const { getObjectStore, resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { cloudStatus } = await import("../src/lib/cloudStatus");

const STAGING = "skills/staging/";
/** The folders that get a marker: all but the one that is cleared. */
const KEPT = BUCKET_LAYOUT.map((f) => f.prefix).filter((p) => p !== STAGING);

const KINDS = [
  {
    name: "Cloud Storage", env: { PHD_GCS_BUCKET: "phd-test", STORAGE_EMULATOR_HOST: gcs.address } as Record<string, string>,
    names: () => [...gcs.objects.keys()].sort(), clear: () => gcs.objects.clear(),
    refuseLists: () => { gcs.before = (request) => (/^GET \/storage\/v1\/b\/phd-test\/o\?/.test(request) ? 403 : undefined); },
    refuseAll: () => { gcs.before = () => 403; },
  },
  {
    name: "S3", env: { PHD_S3_BUCKET: S3_BUCKET, PHD_S3_ENDPOINT: s3.endpoint, AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey } as Record<string, string>,
    names: () => [...s3.objects(S3_BUCKET).keys()].sort(), clear: () => s3.objects(S3_BUCKET).clear(),
    refuseLists: () => { s3.before = (req) => (req.query.has("list-type") ? { status: 403, code: "AccessDenied" } : undefined); },
    refuseAll: () => { s3.before = () => ({ status: 403, code: "AccessDenied" }); },
  },
];

afterEach(() => { gcs.before = null; s3.before = null; });
test.after(async () => { await gcs.close(); await s3.close(); rmSync(dataDir, { recursive: true, force: true }); });

for (const kind of KINDS) {
  /** The line, the folders that the table below it calls "Empty", and how many it calls "Unknown". */
  const look = async (repair = false) => {
    const status = await cloudStatus({ repair });
    return { line: status.checks.find((c) => c.id === "folders")!, absent: status.bucket.folders.filter((f) => f.present === false).map((f) => f.prefix), unknown: status.bucket.folders.filter((f) => f.present === null).length };
  };
  const begin = () => {
    for (const name of OURS) delete process.env[name];
    Object.assign(process.env, kind.env);
    resetConfigCache(); resetStores(); kind.clear();
    return getObjectStore();
  };
  const fine = (detail: string, absent: string[]) => ({ line: { id: "folders", label: "Bucket folders", state: "ok", detail }, absent, unknown: 0 });

  test(`${kind.name}: a folder that nobody used yet is no warning, and looking writes nothing`, async () => {
    begin();
    assert.deepEqual(await look(), fine(`0 of ${KEPT.length} folders are in place. A folder appears by itself with its first file.`, [...KEPT, STAGING]));
    assert.deepEqual(kind.names(), []);
  });

  test(`${kind.name}: a folder with a file in it is there, with or without a marker`, async () => {
    const store = begin();
    // The live dashboard on 29 December 2026: markers from its first day, none in the folder that joined the list later.
    for (const prefix of KEPT) if (prefix !== "documentation/") await store.put(`${prefix}.keep`, "");
    assert.deepEqual(await look(), fine(`${KEPT.length - 1} of ${KEPT.length} folders are in place. A folder appears by itself with its first file.`, ["documentation/", STAGING]));
    await store.put("documentation/p1/0a1b", "a picture");
    assert.deepEqual(await look(), fine(`All ${KEPT.length} folders are in place.`, [STAGING]));
  });

  test(`${kind.name}: the folder that is cleared every day gets no marker, and nobody hears about it`, async () => {
    const store = begin();
    await store.put("rich/a.png", "x");
    assert.deepEqual(await look(true), fine(`Created ${KEPT.length - 1} folders; all ${KEPT.length} are in place.`, [STAGING]));
    assert.deepEqual(kind.names(), ["rich/a.png", ...KEPT.filter((p) => p !== "rich/").map((p) => `${p}.keep`)].sort(), "one marker for each folder that was not there");
    // An upload is on its way, and then it is done.
    await store.put(`${STAGING}u1/p0`, "x");
    assert.deepEqual(await look(), fine(`All ${BUCKET_LAYOUT.length} folders are in place.`, []));
    await store.delete(`${STAGING}u1/p0`);
    assert.deepEqual(await look(), fine(`All ${KEPT.length} folders are in place.`, [STAGING]));
    // The button a second time, and with one folder to make.
    assert.equal((await look(true)).line.detail, `All ${KEPT.length} folders are in place.`);
    await store.delete("rich/a.png");
    assert.equal((await look(true)).line.detail, `Created 1 folder; all ${KEPT.length} are in place.`);
  });

  test(`${kind.name}: a storage that cannot be asked is a warning that says what to do, and no folder is called empty`, async () => {
    const store = begin();
    await store.put("drive/a", "x");
    kind.refuseLists();
    const { line, absent, unknown } = await look();
    assert.equal(line.state, "warn");
    assert.match(line.detail, /^Could not check the folders: ./);
    // File storage worked a moment before, so the first thing is to ask again (#card1918).
    assert.match(line.fix ?? "", kind.name === "S3" ? /^Open this page again in a few minutes\. If this persists: .*may read, write, delete and list/ : /^Open this page again in a few minutes\. If this persists: .*Storage Object Admin role/);
    assert.deepEqual([absent, unknown], [[], BUCKET_LAYOUT.length]);
    // Not even the first file can be written: "File storage" says so, and there is no second line about it.
    kind.refuseAll();
    assert.deepEqual(await look(), { line: undefined, absent: [], unknown: BUCKET_LAYOUT.length });
  });
}
