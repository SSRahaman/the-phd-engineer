import { test } from "node:test";
import assert from "node:assert/strict";
import { EXISTING, called, deploy, noLeak, nothingWritten, settingsOf, type Run } from "./secDeploy2Harness";

/*
  deploy/deploy.sh --objects s3: the app on Cloud Run, the database in Firestore, the FILES in a
  bucket of another cloud that speaks the S3 protocol (Utho object storage, Amazon S3).
  deploy/GOOGLE-UTHO.md is the page a person follows; this is what the script must hold to.

  Three things can go wrong that a person would not see until files were lost or a key had leaked:
    1. the bucket's access key ends up somewhere it can be read (a flag, a process list, the
       service's plain settings) instead of Secret Manager;
    2. a later update, run without the storage flags, quietly points the service back at an empty
       Cloud Storage bucket — every file the app has would show as missing;
    3. the script still creates, checks or grants a Cloud Storage bucket nobody uses.
  Every gcloud call is answered by the stand-in and written down (test/secDeploy2Harness.ts).
*/

const UTHO = ["--objects", "s3", "--s3-bucket", "acme-files", "--s3-endpoint", "https://innoida.utho.io"];
const KEYS = ["phd-engineer-s3-access-key-id", "phd-engineer-s3-secret-access-key"];
const BASE = ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"];
const KEY_ID = "UTHOAKIDEXAMPLE0000001";
const KEY_SECRET = "utho-secret-key-THAT-must-never-leak+0123456789/abcdef";

/** What `gcloud run services describe` answers for a service with these plain settings (and these read from secrets). */
const service = (env: Record<string, string>, fromSecrets: string[] = []) => ({
  spec: { template: { spec: { containers: [{ env: [
    ...Object.entries(env).map(([name, value]) => ({ name, value })),
    ...fromSecrets.map((name) => ({ name, valueFrom: { secretKeyRef: { name: `s-${name}`, key: "latest" } } })),
  ] }] } } },
});
const ON_GCS = service({ PHD_GCS_BUCKET: "old-files", PHD_MODE: "hosted" });
const ON_UTHO = service({ PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "acme-files", PHD_S3_ENDPOINT: "https://innoida.utho.io" });
const text = (r: Run) => (r.out + r.err).replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
const touchedCloudStorage = (r: Run) => r.calls.filter((c) => c.includes("storage") && c.includes("buckets"));

test("provision with the files in Utho: no Cloud Storage bucket is made, read or granted; the service account gets Firestore and its secrets only", async () => {
  const r = await deploy(["provision", ...UTHO], { state: { secrets: [...BASE, ...KEYS] } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(touchedCloudStorage(r), [], "no gcloud storage command ran");
  assert.equal(called(r, "iam service-accounts add-iam-policy-binding").length, 0, "the self-signing grant is for Cloud Storage only");
  assert.ok(!r.calls.some((c) => c.includes("iamcredentials.googleapis.com")), "the IAM Credentials API is not needed: the S3 key signs");
  assert.match(r.out, /3\/7 {2}Files: s3:\/\/acme-files at https:\/\/innoida\.utho\.io/);
  assert.match(r.out, /keep the bucket Private in its panel/);
  // Firestore is still created and its rules still checked: only the files moved.
  assert.equal(called(r, "firestore databases create").length, 1);
  // The service may read the bucket's key, and both halves were already in Secret Manager: kept, not asked for.
  for (const k of KEYS) {
    assert.equal(called(r, "secrets add-iam-policy-binding").filter((c) => c.includes(k)).length, 1, `${k} is readable by the service`);
    assert.match(r.out, new RegExp(`${k} is in Secret Manager: kept as it is`));
  }
  assert.equal(called(r, "secrets create").length, 0);
});

test("the bucket's key is typed at the terminal, reaches Secret Manager on gcloud's standard input, and is on no command line", async () => {
  const r = await deploy(["provision", ...UTHO], { typed: [KEY_ID, KEY_SECRET] });
  assert.equal(r.code, 0, text(r));
  assert.match(text(r), /Access key of the bucket acme-files \(input hidden\): /);
  assert.match(text(r), /Secret key of the bucket acme-files \(input hidden\): /);
  assert.equal(r.state.secretData?.[KEYS[0]], KEY_ID);
  assert.equal(r.state.secretData?.[KEYS[1]], KEY_SECRET);
  for (const secret of [KEY_ID, KEY_SECRET]) {
    assert.ok(!r.calls.some((c) => c.join(" ").includes(secret)), "the key was passed to gcloud as an argument");
    assert.ok(!r.curl.includes(secret), "the key was on curl's command line");
    assert.ok(!text(r).includes(secret), "the key was shown on the terminal");
  }
  noLeak(r);
});

test("with no terminal and no key in Secret Manager the deploy stops right after step 1 and shows the command: no database, no service account, no secret was made", async () => {
  const r = await deploy(["provision", ...UTHO]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Secret Manager has no secret phd-engineer-s3-access-key-id yet \(Access key of the bucket acme-files\), and there is no terminal to ask for it on\. Nothing else was created\./);
  assert.match(r.err, /read -rs V && printf '%s' "\$V" \| gcloud secrets create phd-engineer-s3-access-key-id --data-file=- --project acme-\d+ && unset V/);
  // Step 1 ran (the Secret Manager API must be on to see what it holds); nothing after it did.
  assert.equal(called(r, "services enable").length > 0, true);
  nothingWritten(r);
  assert.equal(called(r, "iam service-accounts create").length, 0);
});

test("the key is asked for before the unattended work: the questions come right after step 1, the grant in step 5", async () => {
  const r = await deploy(["provision", ...UTHO], { typed: [KEY_ID, KEY_SECRET] });
  assert.equal(r.code, 0, text(r));
  const order = (words: string) => r.calls.findIndex((c) => ` ${c.filter((a) => !a.startsWith("-")).join(" ")} `.includes(` ${words} `));
  assert.ok(order("secrets create") > order("services enable"), "after the APIs are on");
  assert.ok(order("secrets create") < order("firestore databases create"), "before the database is made");
  assert.ok(order("projects add-iam-policy-binding") > 0 && order("secrets create") < order("projects add-iam-policy-binding"), "before the service account is granted anything (step 4)");
  assert.match(text(r), /the service may read the S3 bucket's access key \(phd-engineer-s3-access-key-id, phd-engineer-s3-secret-access-key\)/);
});

test("the service is pointed at the Utho bucket: the store is named, the key comes from Secret Manager, no Cloud Storage setting is written", async () => {
  const r = await deploy(["configure", ...UTHO], { state: { ...EXISTING, bucket: null, secrets: [...BASE, ...KEYS] } });
  assert.equal(r.code, 0, r.err);
  const s = settingsOf(r);
  assert.match(s.env, /(^|@@)PHD_OBJECTS_BACKEND=s3(@@|$)/);
  assert.match(s.env, /(^|@@)PHD_S3_BUCKET=acme-files(@@|$)/);
  assert.match(s.env, /(^|@@)PHD_S3_ENDPOINT=https:\/\/innoida\.utho\.io(@@|$)/);
  assert.doesNotMatch(s.env, /PHD_GCS_BUCKET|PHD_S3_REGION|PHD_S3_ADDRESSING|AWS_/, "the key is never a plain setting, and nothing unset is written");
  assert.match(s.secrets, /(^|,)AWS_ACCESS_KEY_ID=phd-engineer-s3-access-key-id:latest(,|$)/);
  assert.match(s.secrets, /(^|,)AWS_SECRET_ACCESS_KEY=phd-engineer-s3-secret-access-key:latest(,|$)/);
  assert.equal(s.removeEnv, "PHD_FIRESTORE_DATABASE", "a new service has no other store to take off");
  assert.deepEqual(touchedCloudStorage(r), [], "the Cloud Storage bucket check is for Cloud Storage only");
  // Amazon S3: a region instead of an endpoint; the addressing is written only when asked for.
  const aws = await deploy(["configure", "--objects", "s3", "--s3-bucket", "acme-files", "--s3-region", "ap-south-1", "--s3-addressing", "virtual"],
    { state: { ...EXISTING, bucket: null, secrets: [...BASE, ...KEYS] } });
  assert.equal(aws.code, 0, aws.err);
  assert.match(settingsOf(aws).env, /(^|@@)PHD_S3_REGION=ap-south-1(@@|$)/);
  assert.match(settingsOf(aws).env, /(^|@@)PHD_S3_ADDRESSING=virtual(@@|$)/);
  assert.doesNotMatch(settingsOf(aws).env, /PHD_S3_ENDPOINT/);
});

test("a step run on its own stops when the bucket's key is not in Secret Manager", async () => {
  const r = await deploy(["configure", ...UTHO], { state: { ...EXISTING, bucket: null } });
  assert.equal(r.code, 1);
  assert.match(r.err, /Secret Manager has no secret phd-engineer-s3-access-key-id, the S3 bucket's access key\. Run \.\/deploy\/deploy\.sh provision/);
  assert.equal(called(r, "run services update").length, 0);
});

test("an update that names no store keeps the service on Utho (the documented 'git pull && deploy.sh --yes')", async () => {
  const r = await deploy(["configure"], { state: { ...EXISTING, bucket: null, service: ON_UTHO, secrets: [...BASE, ...KEYS] } });
  assert.equal(r.code, 0, r.err);
  const s = settingsOf(r);
  assert.match(s.env, /(^|@@)PHD_OBJECTS_BACKEND=s3(@@|$)/);
  assert.match(s.env, /(^|@@)PHD_S3_BUCKET=acme-files(@@|$)/);
  assert.match(s.env, /(^|@@)PHD_S3_ENDPOINT=https:\/\/innoida\.utho\.io(@@|$)/);
  assert.doesNotMatch(s.env, /PHD_GCS_BUCKET/);
  assert.equal(s.removeEnv, "PHD_FIRESTORE_DATABASE");
  assert.deepEqual(touchedCloudStorage(r), []);
  // The same for a service on Cloud Storage: its own bucket, not the default name.
  const gcs = await deploy(["configure"], { state: { ...EXISTING, service: ON_GCS } });
  assert.equal(gcs.code, 0, gcs.err);
  assert.match(settingsOf(gcs).env, /(^|@@)PHD_OBJECTS_BACKEND=gcs@@PHD_GCS_BUCKET=old-files(@@|$)/);
});

test("a running service is never pointed at another file store unless --files-copied says its files are there", async () => {
  const ready = { ...EXISTING, secrets: [...BASE, ...KEYS] };
  const cases: Array<[what: string, args: string[], service: unknown, from: RegExp, to: RegExp]> = [
    ["Cloud Storage → Utho", ["configure", ...UTHO], ON_GCS, /keeps its files in gs:\/\/old-files/, /point it at s3:\/\/acme-files at https:\/\/innoida\.utho\.io/],
    ["Utho → Cloud Storage", ["configure", "--objects", "gcs"], ON_UTHO, /keeps its files in s3:\/\/acme-files at https:\/\/innoida\.utho\.io/, /point it at gs:\/\/acme-\d+-phd-files/],
    ["another Utho bucket", ["configure", "--s3-bucket", "other-files"], ON_UTHO, /keeps its files in s3:\/\/acme-files at/, /point it at s3:\/\/other-files at https:\/\/innoida\.utho\.io/],
    ["another endpoint", ["configure", "--s3-endpoint", "https://storage.example.com"], ON_UTHO, /keeps its files in s3:\/\/acme-files at https:\/\/innoida\.utho\.io/, /point it at s3:\/\/acme-files at https:\/\/storage\.example\.com/],
    ["another Cloud Storage bucket", ["configure", "--bucket", "new-files"], ON_GCS, /keeps its files in gs:\/\/old-files/, /point it at gs:\/\/new-files/],
    ["the whole deploy, before it asks or creates", ["all", "--yes", ...UTHO], ON_GCS, /keeps its files in gs:\/\/old-files/, /point it at s3:\/\/acme-files/],
    ["provision", ["provision", ...UTHO], ON_GCS, /keeps its files in gs:\/\/old-files/, /point it at s3:\/\/acme-files/],
    ["release", ["release", ...UTHO], ON_GCS, /keeps its files in gs:\/\/old-files/, /point it at s3:\/\/acme-files/],
  ];
  const runs = await Promise.all(cases.map(([, args, svc]) => deploy(args, { state: { ...ready, service: svc } })));
  runs.forEach((r, i) => {
    const [what, , , from, to] = cases[i];
    assert.equal(r.code, 1, `${what}: ${r.out}`);
    assert.match(r.err, from, what);
    assert.match(r.err, to, what);
    assert.match(r.err, /every upload, attachment and skill file would show as missing\. Nothing was changed\./, what);
    assert.match(r.err, /then run again with --files-copied/, what);
    nothingWritten(r);
    assert.equal(called(r, "services enable").length, 0, `${what}: stopped before the first step`);
  });

  // Said so: the move happens, and the old kind of store is taken off the service.
  const [toUtho, toGcs] = await Promise.all([
    deploy(["configure", ...UTHO, "--files-copied"], { state: { ...ready, service: ON_GCS } }),
    deploy(["configure", "--objects", "gcs", "--bucket", "b", "--files-copied"], { state: { ...ready, service: ON_UTHO } }),
  ]);
  assert.equal(toUtho.code, 0, toUtho.err);
  assert.match(toUtho.err, /the service moves from gs:\/\/old-files to s3:\/\/acme-files at https:\/\/innoida\.utho\.io \(--files-copied\)/);
  assert.equal(settingsOf(toUtho).removeEnv, "PHD_FIRESTORE_DATABASE,PHD_GCS_BUCKET");
  assert.match(settingsOf(toUtho).env, /(^|@@)PHD_OBJECTS_BACKEND=s3(@@|$)/);
  assert.equal(toGcs.code, 0, toGcs.err);
  assert.equal(settingsOf(toGcs).removeEnv, "PHD_FIRESTORE_DATABASE,PHD_S3_BUCKET,PHD_S3_ENDPOINT,PHD_S3_REGION,PHD_S3_ADDRESSING");
  assert.equal(settingsOf(toGcs).removeSecrets, "PHD_FIRESTORE_DATABASE,AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY");
  assert.match(settingsOf(toGcs).env, /(^|@@)PHD_OBJECTS_BACKEND=gcs@@PHD_GCS_BUCKET=b(@@|$)/);
});

test("--files-copied has no environment variable: a value left in a shell cannot move a service off its files", async () => {
  const r = await deploy(["configure", ...UTHO], { state: { ...EXISTING, service: ON_GCS, secrets: [...BASE, ...KEYS] }, env: { PHD_FILES_COPIED: "1", FILES_COPIED: "1" } });
  assert.equal(r.code, 1);
  assert.match(r.err, /then run again with --files-copied/);
});

test("settings that do not fit together stop the run before anything is asked of Google Cloud", async () => {
  const [incomplete, noStore, both, secretBucket, shape] = await Promise.all([
    deploy(["configure", "--objects", "s3", "--s3-bucket", "acme-files"], { state: EXISTING }),
    deploy(["configure", "--s3-bucket", "acme-files", "--s3-endpoint", "https://innoida.utho.io"], { state: EXISTING }),
    deploy(["configure", ...UTHO, "--bucket", "also-this"], { state: EXISTING }),
    deploy(["configure"], { state: { ...EXISTING, service: service({ PHD_OBJECTS_BACKEND: "s3" }, ["PHD_S3_BUCKET"]) } }),
    deploy(["configure", "--objects", "s3", "--s3-bucket", "acme-files", "--s3-endpoint", "https://innoida.utho.io/some/path"]),
  ]);
  assert.equal(incomplete.code, 1);
  assert.match(incomplete.err, /--objects s3 needs --s3-bucket, and --s3-endpoint \(Utho and other services\) or --s3-region \(Amazon S3\)/);
  assert.equal(noStore.code, 1);
  assert.match(noStore.err, /--s3-bucket and the other S3 settings \(as flags, or as PHD_S3_… in this shell\) need --objects s3 with them\. Without it this run keeps the files in Cloud Storage\./);
  assert.doesNotMatch(noStore.err, /running service/, "there is no service yet: the message must not speak of one");
  assert.equal(both.code, 1);
  assert.match(both.err, /--bucket \(or PHD_GCS_BUCKET\) names a Cloud Storage bucket, and this run keeps the files in S3/);
  assert.equal(secretBucket.code, 1);
  assert.match(secretBucket.err, /reads PHD_S3_BUCKET from a secret, which this script cannot see, and this run writes it as a plain setting\. Nothing was changed\./);
  assert.equal(shape.code, 2);
  assert.match(shape.err, /--s3-endpoint takes the storage's address with https:\/\/ and no path/);
  for (const r of [incomplete, noStore, both, secretBucket, shape]) {
    assert.equal(called(r, "run services update").length, 0);
    assert.equal(called(r, "secrets create").length, 0);
  }
});

test("a service whose store this script cannot name: the person says where the files are to live, and the move still needs --files-copied", async () => {
  const hidden = service({ PHD_GCS_BUCKET: "old-files" }, ["PHD_OBJECTS_BACKEND"]);
  const onDisk = service({ PHD_OBJECTS_BACKEND: "fs" });
  const [secretStore, named, folder, said, onGcs] = await Promise.all([
    deploy(["configure"], { state: { ...EXISTING, service: hidden } }),
    deploy(["configure", "--objects", "gcs"], { state: { ...EXISTING, service: hidden } }),
    deploy(["configure"], { state: { ...EXISTING, service: onDisk } }),
    deploy(["configure", "--objects", "gcs"], { state: { ...EXISTING, service: onDisk } }),
    deploy(["configure", "--s3-bucket", "acme-files", "--s3-endpoint", "https://innoida.utho.io"], { state: { ...EXISTING, service: ON_GCS } }),
  ]);
  // From a secret: gcloud puts no plain setting in its place, so naming the store would end at gcloud's refusal (#card2010).
  for (const r of [secretStore, named]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /reads PHD_OBJECTS_BACKEND from a secret, which this script cannot see, and this run writes it as a plain setting\. Nothing was changed\. Open the service in the Cloud Run console, make PHD_OBJECTS_BACKEND a plain variable with the same value, then run this again\./);
  }
  assert.equal(folder.code, 1);
  assert.match(folder.err, /names "fs" as its file store \(PHD_OBJECTS_BACKEND\), which this script does not manage/);
  // Said where: still a move, so still refused without --files-copied.
  assert.equal(said.code, 1);
  assert.match(said.err, /keeps its files in the store "fs"\. This run would point it at gs:\/\/acme-\d+-phd-files/);
  assert.equal(onGcs.code, 1);
  assert.match(onGcs.err, /--s3-bucket and the other S3 settings are for --objects s3, and the running service keeps its files in Cloud Storage\. Add --objects s3 to move it/);
  for (const r of [secretStore, named, folder, said, onGcs]) assert.equal(called(r, "run services update").length, 0);
});

test("the bucket's browser-upload rule is not this script's to set on Utho: the uploads step changes nothing and says where it is set", async () => {
  const r = await deploy(["uploads"], { state: { ...EXISTING, bucket: null, service: ON_UTHO, secrets: [...BASE, ...KEYS] } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(touchedCloudStorage(r), []);
  assert.match(r.out, /an S3 bucket's rule for browser uploads \(CORS\) is set in its own panel, not by this script: deploy\/GOOGLE-UTHO\.md shows it/);
});
