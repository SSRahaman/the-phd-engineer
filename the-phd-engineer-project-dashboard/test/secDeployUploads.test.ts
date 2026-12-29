import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EXISTING, NUMBER, OWN_BUCKET, called, deploy, noLeak, root, type Run } from "./secDeploy2Harness";

/*
  deploy/deploy.sh and big skill files: the right to sign, and the bucket's two settings.

  >>> WHY: a big skill file goes from the browser straight to the bucket, to an address the app
  signed. That needs three things outside the app: the app's service account may sign as itself,
  the bucket tells browsers that pages on the dashboard's address may send to it (CORS), and the
  bucket clears upload parts nobody finished (a lifecycle rule). Each of them touches something
  that is not the app's alone — every service account of the project, the owner's own CORS
  entries, rules that DELETE files — so what the script leaves alone matters as much as what it
  sets. Only a run against the stand-in gcloud shows either.
*/

const SA = (r: Run) => `phd-engineer@${r.project}.iam.gserviceaccount.com`;
const ORIGIN = `https://phd-engineer-${NUMBER}.us-central1.run.app`;
const OURS_CORS = { origin: [ORIGIN], method: ["PUT"], responseHeader: ["Content-Type", "x-goog-content-length-range"], maxAgeSeconds: 3600 };
const staging = (prefix = "skills/staging/") => ({ action: { type: "Delete" }, condition: { age: 1, matchesPrefix: [prefix] } });
type Bucket = { lifecycle?: { rule: unknown[] }; cors?: unknown[] };
const bucketOf = (r: Run) => r.state.bucket as Bucket;
const updates = (r: Run, flag?: string) => called(r, "storage buckets update").filter((c) => !flag || c.some((a) => a.startsWith(`--${flag}=`)));
// The rule the script prints for adding by hand: the one line of JSON in what it wrote.
const printedRule = (text: string) => {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l.startsWith("{") && l.includes("\"rule\""));
  return line ? (JSON.parse(line) as unknown) : undefined;
};
const service = (env: unknown[]) => ({ spec: { template: { spec: { containers: [{ env }] } } }, status: { url: ORIGIN } });
// `uploads` takes the address and the bucket from the dashboard that runs, so there is one (#card2010).
const RUNS = { ...EXISTING, service: service([{ name: "PHD_MODE", value: "hosted" }]) };
const withBucket = (extra: Bucket) => ({ ...RUNS, bucket: { ...OWN_BUCKET, ...extra } });

// ── the right to sign ─────────────────────────────────────────────────────────────────────────

test("provision lets the service account sign as itself: on that account, to that account, and nowhere else", async () => {
  const r = await deploy(["provision"]);
  assert.equal(r.code, 0, r.err);
  const grants = called(r, "iam service-accounts add-iam-policy-binding");
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].filter((a) => a !== "--quiet" && a !== "--project" && a !== r.project),
    ["iam", "service-accounts", "add-iam-policy-binding", SA(r), `--member=serviceAccount:${SA(r)}`, "--role=roles/iam.serviceAccountTokenCreator"]);
  // On the project, the same role would let the app sign as every service account the project has.
  assert.ok(!r.calls.some((c) => c.includes("projects") && c.some((a) => a.includes("serviceAccountTokenCreator"))), "the signing role was granted on the project");
  assert.match(r.out, /can use Firestore database "\(default\)" and the files in gs:\/\/acme-\d+-phd-files, sign addresses for single files in it as itself, and \(next step\) read its own secrets — the script grants it nothing else/);
  noLeak(r);
});

test("the API the app signs through is turned on in a call of its own", async () => {
  const r = await deploy(["provision"]);
  const enables = called(r, "services enable");
  const own = enables.filter((c) => c.includes("iamcredentials.googleapis.com"));
  assert.equal(own.length, 1);
  assert.deepEqual(own[0].filter((a) => a.endsWith(".googleapis.com")), ["iamcredentials.googleapis.com"], "a project that may not turn it on must still get the app's own APIs");
  assert.match(r.out, /IAM Credentials API on/);
});

test("a project that refuses the signing API or the signing right still deploys, and is told what it costs", async () => {
  const [api, grant] = await Promise.all([
    deploy(["provision"], { state: { credsApiEnableFails: true } }),
    deploy(["provision"], { state: { selfGrantFails: true } }),
  ]);
  assert.equal(api.code, 0, api.err);
  assert.match(api.err, /Could not turn on the IAM Credentials API\. Everything works, but big skill files pass through the app in parts/);
  assert.match(api.err, /gcloud services enable iamcredentials\.googleapis\.com --project acme-\d+/);
  assert.ok(called(api, "secrets add-iam-policy-binding").length > 0, "the steps after it ran");

  assert.equal(grant.code, 0, grant.err);
  assert.match(grant.err, /Could not let phd-engineer@acme-\d+\.iam\.gserviceaccount\.com sign as itself\. Everything works, but big skill files pass through the app in parts/);
  assert.match(grant.err, /--member=serviceAccount:phd-engineer@acme-\d+\.iam\.gserviceaccount\.com --role=roles\/iam\.serviceAccountTokenCreator --project acme-\d+/);
  // What the script says it granted is what it granted.
  assert.match(grant.out, /the files in gs:\/\/acme-\d+-phd-files, and \(next step\) read its own secrets — the script grants it nothing else/);
  assert.doesNotMatch(grant.out, /sign addresses/);
  assert.ok(called(grant, "secrets add-iam-policy-binding").length > 0, "the steps after it ran");
});

// ── the bucket's two settings ────────────────────────────────────────────────────────────────

test("uploads gives a bucket with no settings of its own exactly two: one clean-up rule for the staging folder, one browser rule for the dashboard's address", async () => {
  const r = await deploy(["uploads"], { state: RUNS });
  assert.equal(r.code, 0, r.err);
  assert.equal(updates(r).length, 2);
  assert.equal(updates(r, "lifecycle-file").length, 1);
  assert.equal(updates(r, "cors-file").length, 1);
  assert.deepEqual(bucketOf(r).lifecycle, { rule: [staging()] });
  assert.deepEqual(bucketOf(r).cors, [OURS_CORS]);
  assert.match(r.out, /unfinished uploads: the bucket clears what is older than a day under skills\/staging\/ \(no other folder is touched\)/);
  assert.ok(r.out.includes(`uploads from the browser: a page on ${ORIGIN} may send a file straight to the bucket`), r.out);
  assert.equal(r.err, "");
  // Nothing else of the project is touched by this step.
  for (const w of ["services enable", "projects add-iam-policy-binding", "iam service-accounts add-iam-policy-binding", "storage buckets add-iam-policy-binding", "run services update", "run deploy", "secrets create"]) {
    assert.equal(called(r, w).length, 0, w);
  }
  noLeak(r);
});

test("run again, uploads changes nothing", async () => {
  const r = await deploy(["uploads"], { state: withBucket({ lifecycle: { rule: [staging()] }, cors: [OURS_CORS] }) });
  assert.equal(r.code, 0, r.err);
  assert.equal(updates(r).length, 0);
  assert.match(r.out, /the bucket already clears skills\/staging\//);
  assert.ok(r.out.includes(`the bucket already takes them from ${ORIGIN}`), r.out);
});

test("lifecycle rules the owner made are never sent back through the script: none is changed, and the rule to add is shown", async () => {
  const theirs = [{ action: { type: "Delete" }, condition: { age: 30, matchesPrefix: ["tmp/"], someNewerCondition: 7 } }];
  const r = await deploy(["uploads"], { state: withBucket({ lifecycle: { rule: theirs } }) });
  assert.equal(r.code, 0, r.err);
  assert.equal(updates(r, "lifecycle-file").length, 0, "setting a lifecycle replaces every rule the bucket has");
  assert.deepEqual(bucketOf(r).lifecycle, { rule: theirs });
  assert.match(r.out, /has lifecycle rules of its own\. Setting one replaces them all, so the script changed none\./);
  assert.deepEqual(printedRule(r.out), { rule: [staging()] }, "the rule to add by hand is printed");
  // The browser rule does not depend on it.
  assert.deepEqual(bucketOf(r).cors, [OURS_CORS]);

  // A rule for the staging folder that is already there — whatever its age — is the owner's choice.
  const own = [staging(), { action: { type: "Delete" }, condition: { age: 365 } }];
  own[0].condition.age = 3;
  const has = await deploy(["uploads"], { state: withBucket({ lifecycle: { rule: own } }) });
  assert.equal(updates(has, "lifecycle-file").length, 0);
  assert.match(has.out, /the bucket already clears skills\/staging\//);
});

test("CORS entries the owner made stay as they are, in front of the new one", async () => {
  const theirs = [
    { origin: ["https://other.example"], method: ["GET", "HEAD"], responseHeader: ["Content-Type"], maxAgeSeconds: 60 },
    // Ours in everything but one header: a browser asking to send both would be refused.
    { origin: [ORIGIN], method: ["PUT"], responseHeader: ["Content-Type"], maxAgeSeconds: 3600 },
    // Ours in everything but the method, and ours in everything but the address.
    { origin: [ORIGIN], method: ["GET"], responseHeader: ["Content-Type", "x-goog-content-length-range"], maxAgeSeconds: 3600 },
    { origin: ["https://other.example"], method: ["PUT"], responseHeader: ["Content-Type", "x-goog-content-length-range"], maxAgeSeconds: 3600 },
  ];
  const r = await deploy(["uploads"], { state: withBucket({ cors: theirs }) });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(bucketOf(r).cors, [...theirs, OURS_CORS]);

  // An entry that already lets this address send with both headers is enough, however it is spelled.
  const cases: unknown[][] = [
    [{ origin: ["*"], method: ["PUT", "POST"], responseHeader: ["content-type", "X-Goog-Content-Length-Range", "x-goog-resumable"] }],
    [{ origin: [ORIGIN.toUpperCase() + "/"], method: ["*"], responseHeader: ["Content-Type", "x-goog-content-length-range"], maxAgeSeconds: 5 }],
  ];
  const results = await Promise.all(cases.map((cors) => deploy(["uploads"], { state: withBucket({ cors }) })));
  for (const [i, x] of results.entries()) {
    assert.equal(updates(x, "cors-file").length, 0, `case ${i}`);
    assert.deepEqual(bucketOf(x).cors, cases[i]);
  }
});

test("the address the bucket is told about is the one people use: a custom domain, without the default port, and only https", async () => {
  const [domain, port, plain] = await Promise.all([
    deploy(["uploads", "--url", "https://PhD.Example.com/"], { state: RUNS }),
    deploy(["uploads", "--url", "https://phd.example.com:443"], { state: RUNS }),
    deploy(["uploads", "--url", "http://phd.example.com"], { state: RUNS }),
  ]);
  for (const r of [domain, port]) {
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(bucketOf(r).cors, [{ ...OURS_CORS, origin: ["https://phd.example.com"] }]);
  }
  assert.equal(plain.code, 0, plain.err);
  assert.equal(updates(plain, "cors-file").length, 0);
  assert.equal(bucketOf(plain).cors, undefined);
  assert.match(plain.out, /http:\/\/phd\.example\.com is not an https address, so browsers send files through the app/);
  // The clean-up rule does not depend on the address.
  assert.deepEqual(bucketOf(plain).lifecycle, { rule: [staging()] });
});

test("an address that is only half of one is refused before anything runs", async () => {
  // The service started with it, and everybody who was not signed in got an error page (#card1918).
  const bad = ["phd.example.com", "https//phd.example.com", "ftp://phd.example.com", "https://", "https://phd.example.com@@PHD_MODE=local", "https://phd.example.com/a b",
    // Every link puts its own path behind it: /app/login is no page of this app.
    "https://phd.example.com/app", "https://phd.example.com//"];
  const [flag, fromEnv] = await Promise.all([
    Promise.all(bad.map((url) => deploy(["uploads", "--url", url], { state: EXISTING }))),
    deploy(["uploads"], { state: EXISTING, env: { PHD_PUBLIC_URL: "phd.example.com" } }),
  ]);
  for (const [i, r] of [...flag, fromEnv].entries()) {
    assert.equal(r.code, 2, bad[i]);
    assert.match(r.err, /^--url takes the address people use, with https:\/\/ in front and nothing after the name, such as https:\/\/phd\.example\.com, not '/m);
    assert.deepEqual(r.calls, [], "no gcloud call");
  }
});

test("the clean-up rule follows the prefix the service keeps its files under, and is left out when the prefix cannot be read", async () => {
  const [set, fromEnv, secret] = await Promise.all([
    deploy(["uploads"], { state: { ...EXISTING, service: service([{ name: "PHD_MODE", value: "hosted" }, { name: "PHD_GCS_PREFIX", value: "/team-a/" }]) } }),
    deploy(["uploads"], { state: RUNS, env: { PHD_GCS_PREFIX: "team-b" } }),
    deploy(["uploads"], { state: { ...EXISTING, service: service([{ name: "PHD_GCS_PREFIX", valueFrom: { secretKeyRef: { name: "s", key: "latest" } } }]) } }),
  ]);
  assert.deepEqual(bucketOf(set).lifecycle, { rule: [staging("team-a/skills/staging/")] });
  assert.match(set.out, /under team-a\/skills\/staging\//);
  assert.deepEqual(bucketOf(fromEnv).lifecycle, { rule: [staging("team-b/skills/staging/")] });
  // A rule for the bucket's root would clear a folder of whoever else shares the bucket.
  assert.equal(secret.code, 0, secret.err);
  assert.equal(updates(secret, "lifecycle-file").length, 0);
  assert.equal(bucketOf(secret).lifecycle, undefined);
  assert.match(secret.out, /keeps its files under a prefix this script cannot read, so no clean-up rule was added/);
  assert.deepEqual(bucketOf(secret).cors, [OURS_CORS]);
});

test("a bucket that is someone else's, or not private, is given no setting", async () => {
  const cases = [
    { ...OWN_BUCKET, projectNumber: "999999999999" },
    { ...OWN_BUCKET, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "inherited" } },
  ];
  const results = await Promise.all(cases.map((bucket) => deploy(["uploads"], { state: { ...RUNS, bucket } })));
  for (const r of results) {
    assert.equal(r.code, 1);
    assert.match(r.err, /cannot hold the app's files/);
    assert.equal(updates(r).length, 0);
  }
  const none = await deploy(["uploads"], { state: { ...RUNS, bucket: null } });
  assert.equal(none.code, 1);
  assert.equal(updates(none).length, 0);
});

test("a refused setting, or one the bucket did not keep, is a warning with the way to finish it — never a stopped deploy, never a false 'set'", async () => {
  const [refused, forgot] = await Promise.all([
    deploy(["uploads"], { state: { ...RUNS, bucketUpdateFails: true } }),
    deploy(["uploads"], { state: { ...RUNS, bucketForgets: true } }),
  ]);
  for (const r of [refused, forgot]) {
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out, /the bucket clears what is older|may send a file straight to the bucket/);
    assert.match(r.err, /Could not add the clean-up rule to gs:\/\/acme-\d+-phd-files\. Nothing is lost: the app clears unfinished uploads itself once a day\./);
    assert.deepEqual(printedRule(r.err), { rule: [staging()] }, "the rule to add by hand is printed");
    assert.ok(r.err.includes(`Could not let browsers on ${ORIGIN} send files straight to gs://`), r.err);
    assert.match(r.err, /Everything works without it: big skill files pass through the app in parts\. Run this step again later: \.\/deploy\/deploy\.sh uploads --project acme-\d+ --region us-central1/);
  }
  assert.equal(updates(forgot).length, 2, "both settings were sent, then read back");
});

// ── where the step sits ─────────────────────────────────────────────────────────────────────

test("the whole deploy and `finish` set the bucket up after the self-check settled the address; `status` and `provision` do not", () => {
  const script = readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
  const step = (name: string) => {
    const m = new RegExp(`^  ${name}\\)\\s+(.*) ;;$`, "m").exec(script);
    assert.ok(m, name);
    return m[1].split(";").map((s) => s.trim());
  };
  for (const name of ["all", "finish"]) {
    const run = step(name);
    assert.ok(run.includes("bucket_upload_settings"), name);
    assert.ok(run.indexOf("self_check") < run.indexOf("bucket_upload_settings"), `${name}: the self-check comes first`);
    assert.equal(run.at(-1), "summary");
  }
  assert.deepEqual(step("uploads"), ["bucket_upload_settings"]);
  for (const name of ["status", "provision", "release", "configure"]) assert.ok(!step(name).includes("bucket_upload_settings"), name);
  // The step is in the help people read.
  const help = execFileSync("bash", [path.join(root, "deploy/deploy.sh"), "--help"], { encoding: "utf8" });
  assert.match(help, /deploy\.sh uploads\s+# only the bucket's two settings for big skill files/);
  // …and the help is the header's first part, whole: to the end of its last paragraph and no further.
  assert.match(help, /need nothing installed beyond the gcloud CLI that Cloud Shell already has\./);
  assert.doesNotMatch(help, />>> RULE: every step first asks/);
  assert.match(help, /\nOptions:\n/);
});
