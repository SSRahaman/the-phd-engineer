import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NUMBER, OWN_BUCKET, called, deploy, nothingWritten, root, settingsOf, type Run, type State } from "./secDeploy2Harness";

/*
  A second dashboard in the same Google Cloud project (#card1999).

  >>> WHY: `--service second --database second` got the bucket of the first one. The clean-up of each deletes the files that its own
  database does not know, so every night they deleted each other's pictures and skill files, and no run reported an error.
  The rule since then: two dashboards share their database and their files, or neither.
*/

type Env = Record<string, string | null>;
/** A dashboard as gcloud shows it. A value of null is read from a secret. */
const dashboard = (name: string, region: string, env: Env) => ({
  metadata: { name, labels: { "cloud.googleapis.com/location": region } },
  spec: { template: { spec: { containers: [{ env: Object.entries({ PHD_MODE: "hosted", ...env }).map(([n, value]) => (value === null ? { name: n, valueFrom: { secretKeyRef: { name: "s", key: "latest" } } } : { name: n, value })) }] } } },
});
const FIRST = (project: string, env: Env = {}) => dashboard("phd-engineer", "us-central1", { PHD_GCS_BUCKET: `${project}-phd-files`, ...env });
const OTHER_APP = { metadata: { name: "shop", labels: { "cloud.googleapis.com/location": "us-central1" } }, spec: { template: { spec: { containers: [{ env: [{ name: "PORT", value: "1" }] }] } } } };
const state = (others: readonly unknown[], more: Partial<State> = {}): Partial<State> => ({
  databases: { "(default)": "FIRESTORE_NATIVE", second: "FIRESTORE_NATIVE", old: "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET, others: [OTHER_APP, ...others], ...more,
});
const has = (env: string, name: string) => env.split("@@").find((e) => e.startsWith(`${name}=`))?.slice(name.length + 1);
/** Where a run put the data and the files. No database: "(default)". */
const place = (r: Run, words?: string) => {
  assert.equal(r.code, 0, r.err);
  const { env } = settingsOf(r, words);
  return { database: has(env, "PHD_FIRESTORE_DATABASE") ?? "(default)", prefix: has(env, "PHD_FIRESTORE_PREFIX"), bucket: has(env, "PHD_GCS_BUCKET") };
};
/** The next run is in a project with this number in its name: `acme-N`. Each run here is awaited, so the number is known. */
let project = "acme-0";
const run = async (args: string[], opts: Parameters<typeof deploy>[1] | ((project: string) => Parameters<typeof deploy>[1]) = {}) => {
  const next = `acme-${Number(project.slice(5)) + 1}`;
  const r = await deploy(args, typeof opts === "function" ? opts(next) : opts);
  assert.equal(r.project, next);
  project = next;
  return r;
};

test("beside another dashboard a new one gets a database and a bucket of its own, and says so before the question", async () => {
  const r = await run(["configure", "--service", "second"], (p) => ({ state: state([FIRST(p)]) }));
  assert.deepEqual(place(r), { database: "second", prefix: "phd", bucket: `${r.project}-second-files` });
  assert.equal(r.err, "");
  const shown = await run(["--service", "second"], (p) => ({ state: state([FIRST(p)]) }));
  assert.match(shown.out, new RegExp(`Database {5}Firestore "second" .*\\n {2}Files {8}gs://${shown.project}-second-files\\n`));
  assert.match(shown.out, /The project has a dashboard already, phd-engineer\. This one gets a database and files of its own: what is in the one is not in the other\./);
  assert.match(shown.out, /Firestore's free daily quota covers one database of a project, as a rule the first one made in it\./);
  nothingWritten(shown);
  // Also when the first one has another name and the second the usual one, and when the first is in another region.
  const usual = await run(["configure"], (p) => ({ state: state([dashboard("team-dash", "asia-south1", { PHD_GCS_BUCKET: `${p}-phd-files` })], { databases: { "phd-engineer": "FIRESTORE_NATIVE" } }) }));
  assert.deepEqual(place(usual), { database: "phd-engineer", prefix: "phd", bucket: `${usual.project}-phd-engineer-files` });
  // Its own prefix is a place of its own too, in the database that has the free quota.
  const prefix = await run(["configure", "--service", "second"], (p) => ({ state: state([FIRST(p)]), env: { PHD_FIRESTORE_PREFIX: "two" } }));
  assert.deepEqual(place(prefix), { database: "(default)", prefix: "two", bucket: `${prefix.project}-second-files` });
});

test("the only dashboard of a project keeps the short names, whatever it is called", async () => {
  for (const service of ["phd-engineer", "my-own-dashboard-of-the-team-b"]) {
    const r = await run(["configure", "--service", service], { state: state([]) });
    assert.deepEqual(place(r), { database: "(default)", prefix: "phd", bucket: `${r.project}-phd-files` });
    assert.equal(r.err, "");
  }
});

test("the name of a bucket stays within 63 characters", async () => {
  const service = "a-long-name-for-a-dashboard-xy", id = "a-project-with-thirty-letters1";
  const r = await deploy(["configure", "--project", id, "--service", service], { state: state([dashboard("phd-engineer", "us-central1", {})], { databases: { [service]: "FIRESTORE_NATIVE" } }) });
  project = r.project;
  assert.deepEqual([service.length, id.length, place(r).bucket], [30, 30, "a-project-with-thirty-letters1-a-long-name-for-a-dashboar-files"]);
  assert.equal(place(r).bucket!.length, 63);
});

test("a dashboard that is there keeps its place, and its update says nothing about the other one", async () => {
  const second = (p: string) => dashboard("second", "us-central1", { PHD_FIRESTORE_DATABASE: "second", PHD_FIRESTORE_PREFIX: "phd", PHD_GCS_BUCKET: `${p}-second-files` });
  for (const step of [["configure"], ["release"], []]) {
    const words = step[0] === "configure" ? "run services update" : "run deploy";
    const again = await run([...step, "--service", "second"], (p) => ({ state: state([FIRST(p)], { service: second(p) }) }));
    if (step.length) assert.deepEqual(place(again, words), { database: "second", prefix: "phd", bucket: `${again.project}-second-files` });
    assert.doesNotMatch(again.err + again.out, /of its own|same dashboard/);
    const first = await run(step, (p) => ({ state: state([second(p)], { service: FIRST(p) }) }));
    if (step.length) assert.deepEqual(place(first, words), { database: "(default)", prefix: "phd", bucket: `${first.project}-phd-files` });
    assert.doesNotMatch(first.err + first.out, /of its own|same dashboard/);
  }
});

test("sharing only the files is refused in every step, before anything changes, and each way out works", async () => {
  for (const step of [[], ["provision"], ["release"], ["configure"], ["finish"]]) {
    const r = await run([...step, "--yes", "--service", "second", "--bucket", `acme-${Number(project.slice(5)) + 1}-phd-files`], (p) => ({ state: state([FIRST(p)]) }));
    assert.equal(r.code, 1, step[0]);
    assert.ok(r.err.includes(`Stopped: The dashboard phd-engineer (us-central1) keeps its files in gs://${r.project}-phd-files too, but its data in database "(default)" (collections "phd_…"). The data of second is in database "second" (collections "phd_…"). Two dashboards with the same files and different databases delete each other's pictures and skill files, every day and for good. Nothing was changed.`), r.err);
    assert.ok(r.err.includes(`\n  For a dashboard of its own, run this again with another bucket: --bucket NAME.\n  For the same dashboard at a second address, run this again with its database and its files: --database "(default)" --bucket ${r.project}-phd-files.\n`), r.err);
    nothingWritten(r);
  }
  const own = await run(["configure", "--service", "second", "--bucket", "my-other-files"], (p) => ({ state: state([FIRST(p)]) }));
  assert.deepEqual(place(own), { database: "second", prefix: "phd", bucket: "my-other-files" });
  const both = await run(["configure", "--service", "second", "--database", "(default)", "--bucket", `acme-${Number(project.slice(5)) + 1}-phd-files`], (p) => ({ state: state([FIRST(p)]) }));
  assert.deepEqual(place(both), { database: "(default)", prefix: "phd", bucket: `${both.project}-phd-files` });
  // The prefix is a part of the place, too.
  const prefix = await run(["configure", "--service", "second", "--database", "(default)", "--bucket", "team-files"], { state: state([dashboard("phd-engineer", "us-central1", { PHD_GCS_BUCKET: "team-files", PHD_FIRESTORE_PREFIX: "acme" })]) });
  assert.match(prefix.err, /with its database and its files: --database "\(default\)" --bucket team-files, with PHD_FIRESTORE_PREFIX=acme in front of the command\./);
});

test("sharing only the database is refused as well, and each way out works", async () => {
  const args = ["configure", "--service", "second", "--database", "(default)"];
  const r = await run(args, (p) => ({ state: state([FIRST(p)]) }));
  assert.equal(r.code, 1);
  assert.ok(r.err.includes(`The dashboard phd-engineer (us-central1) keeps its data in database "(default)" (collections "phd_…") too, but its files in gs://${r.project}-phd-files. The files of second are in gs://${r.project}-second-files. Two dashboards with the same data and different places for files miss each other's pictures and uploads. Nothing was changed.`), r.err);
  assert.ok(r.err.includes(`\n  For a dashboard of its own, run this again with another database: --database NAME.\n  For the same dashboard at a second address, run this again with its database and its files: --database "(default)" --bucket ${r.project}-phd-files.\n`), r.err);
  nothingWritten(r);
  // Two that share both are moved to another bucket one after the other. The person says that the files are there.
  const moved = await run([...args, "--bucket", "new-files", "--files-copied"], (p) => ({ state: state([FIRST(p)], { service: dashboard("second", "us-central1", { PHD_GCS_BUCKET: `${p}-phd-files` }) }) }));
  assert.equal(place(moved).bucket, "new-files");
  assert.match(moved.err, /Move phd-engineer as well: run this for it with --files-copied too\./);
  // While only one of them has moved, each update names the steps that end it.
  const between = await run(["configure"], (p) => ({ state: state([dashboard("second", "us-central1", { PHD_GCS_BUCKET: "new-files" })], { service: FIRST(p) }) }));
  assert.equal(between.code, 0, between.err);
  assert.ok(between.err.endsWith('miss each other\'s pictures and uploads. deploy/README.md says how to give both the same files: "Two with the same data and different buckets".\n'), between.err);
});

test("the guide has each section that the script names", () => {
  const guide = readFileSync(path.join(root, "deploy/README.md"), "utf8"), script = readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
  const named = [...script.matchAll(/deploy\/README\.md[^"\\\n]*\\?"([^"\\\n]+)\\?"/g)].map((m) => m[1]);
  assert.ok(named.length > 8, String(named));
  for (const n of new Set(named)) assert.ok(guide.split("\n").some((l) => /^#+ /.test(l) && l.replace(/^#+ /, "") === n), n);
});

test("another region than the one where the dashboard runs stops, also beside a second one, and says how to go on", async () => {
  // Beside a second dashboard this run made an empty database and an empty bucket (#card1998). Alone, it missed the places of a dashboard that has its own.
  const there = (env: Env = {}) => (p: string) => dashboard("phd-engineer", "asia-south1", { PHD_GCS_BUCKET: `${p}-phd-files`, ...env });
  const second = dashboard("second", "asia-south1", { PHD_GCS_BUCKET: "second-files", PHD_FIRESTORE_DATABASE: "second" });
  for (const step of [[], ["provision"], ["release"], ["configure"], ["finish"]]) for (const others of [[], [second]]) {
    const r = await run([...step, "--yes"], (p) => ({ state: state([there()(p), ...others]) }));
    assert.equal(r.code, 1, step[0]);
    assert.ok(r.err.includes(`Stopped: phd-engineer runs in asia-south1, and this run is for us-central1, where it would make a second one. Nothing was changed.\n  To update the one that runs, run this again with --region asia-south1.\n  To open the same dashboard in us-central1 as well, for example to move it there, run this again with --database "(default)" --bucket ${r.project}-phd-files.\n`), r.err);
    nothingWritten(r);
  }
  const own = await run(["configure"], (p) => ({ state: state([there({ PHD_FIRESTORE_DATABASE: "old", PHD_FIRESTORE_PREFIX: "acme" })(p)]) }));
  assert.match(own.err, /run this again with --database "old" --bucket acme-\d+-phd-files, with PHD_FIRESTORE_PREFIX=acme in front of the command\./);
  // Only one of the two is no answer. Both are, and then it is one dashboard at two addresses.
  const half = await run(["configure", "--database", "(default)"], (p) => ({ state: state([there()(p)]) }));
  assert.match(half.err, /Stopped: phd-engineer runs in asia-south1/);
  const both = await run(["--database", "(default)", "--bucket", `acme-${Number(project.slice(5)) + 1}-phd-files`], (p) => ({ state: state([there()(p), second]) }));
  assert.match(both.out, /This is the same dashboard as phd-engineer \(asia-south1\), at a second address: both use this database and these files\. Its sign-in options are its own, so name the ones that the first one has\./);
  // `uploads` makes no service, but it takes the address and the bucket from the one that runs. It gave this bucket a rule for an
  // address where nothing runs (#card2010).
  const bucket = await run(["uploads"], (p) => ({ state: state([there()(p)]) }));
  assert.match(bucket.err, /Stopped: There is no service phd-engineer in us-central1\. .*\n {2}It runs in asia-south1: run this again with --region asia-south1\.\n/);
  nothingWritten(bucket);
});

test("phd-engineer, deleted and deployed again beside a second dashboard, finds its data and its files", async () => {
  const second = (env: Env = {}) => (p: string) => dashboard("second", "us-central1", { PHD_FIRESTORE_DATABASE: "second", PHD_GCS_BUCKET: `${p}-second-files`, ...env });
  const again = await run(["configure"], (p) => ({ state: state([second()(p)]) }));
  assert.deepEqual(place(again), { database: "(default)", prefix: "phd", bucket: `${again.project}-phd-files` });
  // The second one has the bucket of the first, from before 29 December 2026: that is refused, and no empty dashboard is made.
  const shared = await run(["configure"], (p) => ({ state: state([second({ PHD_GCS_BUCKET: `${p}-phd-files` })(p)]) }));
  assert.match(shared.err, /Stopped: The dashboard second \(us-central1\) keeps its files in .* too, but its data in database "second"/);
  // Any other name is a new dashboard.
  const third = await run(["configure", "--service", "third-one"], (p) => ({ state: state([second()(p)], { databases: { "third-one": "FIRESTORE_NATIVE" } }) }));
  assert.deepEqual(place(third), { database: "third-one", prefix: "phd", bucket: `${third.project}-third-one-files` });
});

test("a second address gets the encryption secret of the first, so a saved Git account opens at both", async () => {
  const first = (p: string) => { const d = FIRST(p); d.spec.template.spec.containers[0].env.push({ name: "PHD_SECRET", valueFrom: { secretKeyRef: { name: "phd-engineer-secret", key: "latest" } } }); return d; };
  const both = (p: string) => ["--service", "second", "--database", "(default)", "--bucket", `${p}-phd-files`], next = () => both(`acme-${Number(project.slice(5)) + 1}`);
  const made = await run(["provision", ...next()], (p) => ({ state: state([first(p)]) }));
  assert.equal(made.code, 0, made.err);
  assert.deepEqual(called(made, "secrets create").map((c) => c[c.indexOf("create") + 1]), ["second-setup-code", "second-cron-secret"]);
  assert.ok(called(made, "secrets add-iam-policy-binding").some((c) => c.includes("phd-engineer-secret") && c.includes(`--member=serviceAccount:second@${made.project}.iam.gserviceaccount.com`)), "its own service account may read it");
  assert.match(settingsOf(await run(["configure", ...next()], (p) => ({ state: state([first(p)]) }))).secrets, /^PHD_SECRET=phd-engineer-secret:latest,PHD_SETUP_CODE=second-setup-code:latest,/);
  // One that has a secret of its own already keeps it: what it saved can be opened with no other.
  const had = await run(["configure", "--service", "second"], (p) => ({ state: state([first(p)], { service: dashboard("second", "us-central1", { PHD_GCS_BUCKET: `${p}-phd-files`, PHD_SECRET: null }) }) }));
  assert.match(settingsOf(had).secrets, /^PHD_SECRET=s:latest,/);
});

test("two that share a bucket already are updated with a warning, until one has its own", async () => {
  const pair = (p: string) => ({ first: FIRST(p), second: dashboard("second", "us-central1", { PHD_GCS_BUCKET: `${p}-phd-files`, PHD_FIRESTORE_DATABASE: "second" }) });
  for (const [service, args] of [["second", ["--service", "second"]], ["first", []]] as const) {
    const r = await run(["configure", ...args], (p) => ({ state: state([pair(p)[service === "first" ? "second" : "first"]], { service: pair(p)[service] }) }));
    assert.equal(place(r).bucket, `${r.project}-phd-files`);
    assert.match(r.err, /! The dashboard .* delete each other's pictures and skill files, every day and for good\. deploy\/README\.md says how to part them: "A second dashboard in the same project"\./);
    assert.equal(r.err.match(/for good/g)?.length, 1, "said once");
  }
  const parted = await run(["configure", "--service", "second", "--bucket", "second-files", "--files-copied"], (p) => ({ state: state([pair(p).first], { service: pair(p).second }) }));
  assert.equal(place(parted).bucket, "second-files");
  assert.doesNotMatch(parted.err, /for good/);
  // An update that makes a new pair is no update of an old one.
  const worse = await run(["configure", "--service", "second", "--database", "second"], (p) => ({ state: state([FIRST(p)], { service: dashboard("second", "us-central1", { PHD_GCS_BUCKET: `${p}-phd-files` }) }) }));
  assert.equal(worse.code, 1);
  nothingWritten(worse);
});

test("a folder of its own inside the bucket is a place of its own, and so is a bucket of the same name in another cloud", async () => {
  const folder = await run(["configure"], { state: state([dashboard("second", "us-central1", { PHD_GCS_BUCKET: "team-files", PHD_FIRESTORE_DATABASE: "second", PHD_GCS_PREFIX: "/second/" })], { service: dashboard("phd-engineer", "us-central1", { PHD_GCS_BUCKET: "team-files" }) }) });
  assert.equal(place(folder).bucket, "team-files");
  assert.equal(folder.err, "");
  const S3 = { PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "team-files", PHD_S3_ENDPOINT: "https://innoida.utho.io/" }, key = ["second-s3-access-key-id", "second-s3-secret-access-key"];
  const flags = (endpoint: string) => ["configure", "--service", "second", "--objects", "s3", "--s3-bucket", "team-files", "--s3-endpoint", endpoint];
  const secrets = [...key, "second-secret", "second-setup-code", "second-cron-secret"];
  const same = await run(flags("https://INNOIDA.utho.io"), { state: state([dashboard("phd-engineer", "us-central1", S3)], { secrets }) });
  assert.equal(same.code, 1);
  assert.match(same.err, /keeps its files in s3:\/\/team-files at https:\/\/innoida\.utho\.io too, but its data in database "\(default\)"/);
  assert.match(same.err, /For a dashboard of its own, run this again with another bucket: --s3-bucket NAME\./);
  const elsewhere = await run(flags("https://innoida-2.utho.io"), { state: state([dashboard("phd-engineer", "us-central1", S3)], { secrets }) });
  assert.equal(elsewhere.code, 0, elsewhere.err);
  // The same data with the files of the first one in S3: there is no bucket to name here.
  const data = await run(["configure", "--service", "second", "--database", "(default)"], { state: state([dashboard("phd-engineer", "us-central1", S3)]) });
  assert.match(data.err, /with its database and its files: --database "\(default\)" --objects s3 --s3-bucket team-files --s3-endpoint https:\/\/innoida\.utho\.io\./);
});

test("when the services cannot be listed, a new dashboard and a move stop, and an update goes on", async () => {
  const listError = "PERMISSION_DENIED: Permission 'run.services.list' denied on resource 'projects/acme/locations/-/services' (or resource may not exist).";
  const own = (p: string) => ({ service: FIRST(p), listError });
  const fresh = await run(["configure"], { state: state([], { listError }) });
  const move = await run(["configure", "--database", "old", "--data-copied"], (p) => ({ state: state([], own(p)) }));
  for (const r of [fresh, move]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /Stopped: Could not list the services of acme-\d+ \(ERROR: \(gcloud\.run\.services\.list\) PERMISSION_DENIED: .*\)\. The deploy does not go on .* Nothing was changed\. .*gcloud run services list --project acme-\d+/);
    nothingWritten(r);
  }
  const update = await run(["configure"], (p) => ({ state: state([], own(p)) }));
  assert.equal(place(update).bucket, `${update.project}-phd-files`);
  assert.equal(update.err, "");
  // A region that does not answer: gcloud shows the rest, warns and ends well. The other dashboard may be there.
  const silentRegions = ["asia-south1"];
  const silent = await run(["configure"], { state: state([], { silentRegions }) });
  assert.equal(silent.code, 1);
  assert.match(silent.err, /Stopped: Could not list the services of acme-\d+ \(WARNING: The following Cloud Run regions did not respond: asia-south1\. List results may be incomplete\.\)\./);
  nothingWritten(silent);
  const goesOn = await run(["configure"], (p) => ({ state: state([], { service: FIRST(p), silentRegions }) }));
  assert.equal(goesOn.code, 0, goesOn.err);
  // Before step 1 the API is off in a new project. Nothing runs there then.
  const off = "PERMISSION_DENIED: Cloud Run Admin API has not been used in project 1 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/run.googleapis.com/overview?project=1 then retry.";
  const first = await run(["provision"], { state: state([], { listError: off, serviceError: off }) });
  assert.equal(first.code, 0, first.err);
  assert.equal(called(first, "storage buckets describe").at(-1)?.at(-3), `gs://${first.project}-phd-files`);
});

test("a name that cannot be used is refused before anything is asked", async () => {
  for (const name of ["phd", "Second", "second-", "2nd-dashboard", "a-name-with-thirty-one-letters-", "a-name-that-has-thirty-one-chars", "second --yes"]) {
    const r = await run(["--service", name], { state: state([]) });
    assert.equal(r.code, 2, name);
    assert.ok(r.err.includes(`--service takes a name of 6 to 30 lower-case letters, digits and hyphens, a letter first and no hyphen last, not '${name}'.`), r.err);
    assert.deepEqual(r.calls, []);
  }
});

test("the address of a second dashboard, and the names of what belongs to it, have its name in them", async () => {
  const r = await run(["configure", "--service", "second"], (p) => ({ state: state([FIRST(p)]) }));
  const s = settingsOf(r);
  assert.equal(has(s.env, "PHD_PUBLIC_URL"), `https://second-${NUMBER}.us-central1.run.app`);
  assert.equal(s.value("--service-account"), `second@${r.project}.iam.gserviceaccount.com`);
  assert.equal(s.secrets, "PHD_SECRET=second-secret:latest,PHD_SETUP_CODE=second-setup-code:latest,PHD_CRON_SECRET=second-cron-secret:latest");
});
