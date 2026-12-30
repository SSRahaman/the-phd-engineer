import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { NUMBER, OWN_BUCKET, called, deploy, nothingWritten, published, settingsOf, wrap, type Run, type State } from "./secDeploy2Harness";

/*
  deploy/deploy.sh meets a running service in a rare state (#card2010): a version that never started, traffic that somebody fixed, a
  setting with no value, a service made by hand, a key or a database of another project.

  >>> WHY: the script keeps what the dashboard has. In each of these states it read something else than what people use, or it pointed
  the dashboard at a place where nothing is, and it ended with "Done". The clean-up then deletes the files that the new place does not know.
*/

/** What a service has: a plain setting, or one read from a secret. "" is a setting that is there with no value. */
type Env = Record<string, string | { from: string }>;
const from = (ref: string) => ({ from: ref });
type More = { size?: { memory: string; cpu: string; requests: number; min?: string; max?: string }; aliases?: string };

/** One version of a service as gcloud describes it. The template of the service has the same shape. No value: gcloud shows the name alone. */
const version = (env: Env, { size, aliases }: More = {}) => ({
  metadata: { annotations: {
    ...(size?.min && { "autoscaling.knative.dev/minScale": size.min }), ...(size?.max && { "autoscaling.knative.dev/maxScale": size.max }),
    ...(aliases && { "run.googleapis.com/secrets": aliases }),
  } },
  spec: {
    ...(size && { containerConcurrency: size.requests }),
    containers: [{
      env: Object.entries(env).map(([name, value]) => {
        if (typeof value === "string") return value ? { name, value } : { name };
        const [secret, key] = value.from.split(":");
        return { name, valueFrom: { secretKeyRef: { name: secret, key } } };
      }),
      ...(size && { resources: { limits: { cpu: size.cpu, memory: size.memory } } }),
    }],
  },
});
const service = (env: Env, more?: More) => ({ spec: { template: version(env, more) } });
/** Another dashboard of the project, or this one with a name and a region of its own. */
const dashboard = (name: string, env: Env, more?: More) => ({ metadata: { name, labels: { "cloud.googleapis.com/location": "us-central1" } }, ...service(env, more) });

const OLD = "phd-engineer-00001-abc", NEWEST = "phd-engineer-00002-xyz";
/** People use OLD, and a later update made NEWEST. That one never started, or the traffic goes to versions by their names. */
const behind = (old: ReturnType<typeof version>, newest: ReturnType<typeof version>, shares?: Record<string, number>) => {
  const traffic = shares ? Object.entries(shares).map(([revisionName, percent]) => ({ revisionName, percent })) : undefined;
  return {
    service: {
      spec: { template: newest, traffic: traffic ?? [{ latestRevision: true, percent: 100 }] },
      status: { latestCreatedRevisionName: NEWEST, latestReadyRevisionName: shares ? NEWEST : OLD, traffic: traffic ?? [{ revisionName: OLD, latestRevision: true, percent: 100 }] },
    },
    revisions: { [OLD]: old },
  };
};

const SET: Env = { PHD_MODE: "hosted", PHD_OBJECTS_BACKEND: "gcs", PHD_GCS_BUCKET: "team-files" };
const PLACE: Env = { PHD_FIRESTORE_DATABASE: "team-db", PHD_FIRESTORE_PREFIX: "acme", PHD_PUBLIC_URL: "https://phd.example.com" };
const S3 = ["--objects", "s3", "--s3-bucket", "acme-files", "--s3-endpoint", "https://innoida.utho.io"];
const SECRETS = ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret", "phd-engineer-s3-access-key-id", "phd-engineer-s3-secret-access-key"];
const STABLE = `https://phd-engineer-${NUMBER}.us-central1.run.app`;
const state = (more: Partial<State>): Partial<State> => ({
  databases: { "(default)": "FIRESTORE_NATIVE", "team-db": "FIRESTORE_NATIVE", "new-db": "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET, secrets: SECRETS, ...more,
});

/**
 * What the service has after the run. An update puts its settings on top of the newest version's: it takes plain ones off, writes plain
 * ones, then does the same with those from secrets. gcloud refuses to write one of the other kind over a setting that is there.
 */
const outcome = (r: Run, newest: Env, words?: string): Env => {
  assert.equal(r.code, 0, r.err);
  const s = settingsOf(r, words), env: Env = { ...newest };
  const take = (names: string | undefined, plain: boolean) => { for (const n of (names ?? "").split(",")) if (n in env && (typeof env[n] === "string") === plain) delete env[n]; };
  const write = (list: string[], value: (v: string) => Env[string]) => {
    for (const e of list) {
      const n = e.slice(0, e.indexOf("=")), v = value(e.slice(n.length + 1));
      assert.ok(!(n in env) || typeof env[n] === typeof v, `gcloud refuses this update: ${n} has already been set with a different type`);
      env[n] = v;
    }
  };
  take(s.removeEnv, true); write(s.env.replace("^@@^", "").split("@@"), (v) => v);
  take(s.removeSecrets, false); write(s.secrets.split(","), from);
  return env;
};
/** Some of the settings, by their names. One that is not there is undefined. */
const only = (env: Env, ...names: string[]) => names.map((n) => env[n]);
const allCalls = (r: Run) => r.calls.map((c) => c.join(" ")).join("\n");
/** The databases that this run gave the service account access to. */
const granted = (r: Run) => r.calls.filter((c) => c.includes("add-iam-policy-binding") && c.includes("--role=roles/datastore.user")).map((c) => /databases\/([^"]+)"/.exec(c.join(" "))![1]);
/** Runs that have nothing to do with each other, side by side. */
const each = <T,>(list: readonly T[], f: (item: T) => Promise<void>) => Promise.all(list.map(f));
const stopped = (r: Run, sentence: string) => {
  assert.equal(r.code, 1, `${r.out}\n${r.err}`);
  assert.ok(r.err.includes(sentence), r.err);
  nothingWritten(r);
};

// The dashboard itself, for the steps that ask it.
let server: Server;
const url = () => { const a = server.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };
before(async () => {
  server = createServer((req, res) => { res.end(req.url?.startsWith("/api/cron/setup") ? JSON.stringify({ ok: true, checks: [{ state: "ok", label: "Database", detail: "answers" }] }) : '{"ok":true}'); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
});
after(() => { server?.close(); });

// ── the version that people use ──────────────────────────────────────────────────────────────

test("after a move whose version did not start, every step stays with what people use, and says so", async () => {
  const people: Env = { ...SET, ...PLACE, PHD_PUBLIC_URL: url() };
  const moved: Env = { ...SET, PHD_GCS_BUCKET: "new-files", PHD_FIRESTORE_DATABASE: "new-db", PHD_FIRESTORE_PREFIX: "beta", PHD_PUBLIC_URL: "http://127.0.0.1:9" };
  const at = behind(version(people, { size: { memory: "8Gi", cpu: "2", requests: 12, min: "1", max: "7" } }), version(moved, { size: { memory: "16Gi", cpu: "4", requests: 99, min: "3", max: "50" } }));
  await each([["--yes"], ["provision"], ["release"], ["configure"], ["finish"], ["uploads"], ["status"]], async (step) => {
    const r = await deploy(step, { state: state(at) });
    assert.equal(r.code, 0, `${step}: ${r.err}`);
    const said = `People use version ${OLD} of phd-engineer. The newest one, ${NEWEST}, has not started. So this run starts from what ${OLD} has: its database, its files, its address and its size.\n`;
    assert.equal(r.out.split(said).length, 2, `${step}: said once`);
    assert.doesNotMatch(allCalls(r) + r.curl, /new-db|new-files|beta|127\.0\.0\.1:9\b|16Gi/, `${step}: a place that nobody uses`);
    const words = { "--yes": "run deploy", release: "run deploy", configure: "run services update", finish: "run services update" }[step[0]];
    if (words) {
      assert.deepEqual(only(outcome(r, moved, words), ...Object.keys(people)), Object.values(people));
      const s = settingsOf(r, words);
      assert.deepEqual(["--memory", "--cpu", "--concurrency", "--min-instances", "--max-instances"].map((f) => s.value(f)), ["8Gi", "2", "12", "1", "7"]);
    }
  });
});

test("what only the version that never started has is taken off again: another store, another sign-in, another folder", async () => {
  const people: Env = { ...SET, ...PLACE, PHD_GCS_PREFIX: "team", PHD_ALLOWED_EMAILS: "old@example.com", PHD_CRON_SECRET: from("phd-engineer-cron-secret:latest") };
  const newest: Env = {
    ...PLACE, PHD_MODE: "hosted", PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "new-files", PHD_S3_ENDPOINT: "https://s3.example.com", PHD_S3_ADDRESSING: "path", PHD_S3_PREFIX: "new",
    AWS_ACCESS_KEY_ID: from("phd-engineer-s3-access-key-id:latest"), AWS_SECRET_ACCESS_KEY: from("phd-engineer-s3-secret-access-key:latest"),
    PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "fire-other", PHD_FIREBASE_GOOGLE: "1", PHD_FIREBASE_API_KEY: from("phd-engineer-firebase-api-key:latest"),
    PHD_GCS_PREFIX: "new", PHD_DB_BACKEND: "memory", PHD_ALLOWED_EMAILS: "new@example.com", TZ: "Asia/Kolkata",
  };
  const at = behind(version(people), version(newest));
  const [configure, shown] = await Promise.all([deploy(["configure"], { state: state(at) }), deploy([], { state: state(at) })]);
  assert.deepEqual(outcome(configure, newest), {
    ...people, PHD_GCP_PROJECT: configure.project, PHD_SECRET: from("phd-engineer-secret:latest"), PHD_SETUP_CODE: from("phd-engineer-setup-code:latest"),
    // What says nothing about the places stays as the last update left it, and the screen shows that.
    PHD_ALLOWED_EMAILS: "new@example.com", TZ: "Asia/Kolkata",
  });
  assert.match(shown.out, /Allow-list {3}new@example\.com — kept from the running service/);
  assert.match(shown.out, /Sign-in {6}the app's own: email and password\n/);
  // The other way: people are on S3 with Firebase, and the version that never started went back to Cloud Storage.
  const back = await deploy(["configure"], { state: state({ ...behind(version({ ...newest, PHD_FIREBASE_PROJECT: "acme-1" }), version(people)), secrets: [...SECRETS, "phd-engineer-firebase-api-key"] }) });
  assert.match(back.err, /Firebase Authentication is not set up in the project acme-1 /, "the project that keeps the passwords of the version in use");
});

test("the move can be made again, and only with the flag; the place that people use needs none", async () => {
  const people: Env = { ...SET, ...PLACE }, moved: Env = { ...people, PHD_FIRESTORE_DATABASE: "new-db" }, at = behind(version(people), version(moved));
  const [again, without, named, files] = await Promise.all([
    deploy(["configure", "--database", "new-db", "--data-copied"], { state: state(at) }), deploy(["configure", "--database", "new-db"], { state: state(at) }),
    deploy(["configure", "--database", "team-db"], { state: state(at) }), deploy(["configure", ...S3, "--files-copied"], { state: state(at) }),
  ]);
  assert.equal(outcome(again, moved).PHD_FIRESTORE_DATABASE, "new-db");
  assert.match(again.err, /the service moves from database "team-db" \(collections "acme_…"\) to database "new-db" /);
  stopped(without, 'The running service keeps its data in database "team-db" (collections "acme_…"). This run would point it at database "new-db"');
  assert.equal(outcome(named, moved).PHD_FIRESTORE_DATABASE, "team-db");
  assert.deepEqual(only(outcome(files, moved), "PHD_FIRESTORE_DATABASE", "PHD_OBJECTS_BACKEND", "PHD_GCS_BUCKET", "PHD_S3_BUCKET"), ["team-db", "s3", undefined, "acme-files"]);
});

test("traffic that somebody sent to an older version counts, and a split goes by what most people use", async () => {
  const people: Env = { ...SET, ...PLACE }, moved: Env = { ...people, PHD_FIRESTORE_DATABASE: "new-db" };
  for (const [shares, database, why] of [
    [{ [OLD]: 100 }, "team-db", "gets 0 percent of the traffic"], [{ [OLD]: 90, [NEWEST]: 10 }, "team-db", "gets 10 percent of the traffic"],
    [{ [OLD]: 50, [NEWEST]: 50 }, "new-db", ""], [{ [OLD]: 0, [NEWEST]: 100 }, "new-db", ""],
  ] as const) {
    const r = await deploy(["configure"], { state: state(behind(version(people), version(moved), shares)) });
    assert.equal(outcome(r, moved).PHD_FIRESTORE_DATABASE, database, JSON.stringify(shares));
    assert.equal(r.out.includes(`The newest one, ${NEWEST}, ${why}. So this run starts from`), Boolean(why), r.out);
    assert.equal(called(r, "run revisions describe").length, why ? 1 : 0);
  }
});

test("while people use the newest version, or none has started yet, its settings are the only ones: nothing more is asked", async () => {
  const env: Env = { ...SET, ...PLACE }, spec = { template: version(env), traffic: [{ latestRevision: true, percent: 100 }] };
  const first = { latestCreatedRevisionName: OLD, traffic: [{ latestRevision: true, percent: 100 }] };
  for (const status of [first, { ...first, latestReadyRevisionName: OLD, traffic: [{ revisionName: OLD, latestRevision: true, percent: 100 }] }]) {
    const r = await deploy(["configure"], { state: state({ service: { spec, status } }) });
    assert.deepEqual(only(outcome(r, env), ...Object.keys(env)), Object.values(env));
    assert.equal(called(r, "run revisions describe").length, 0);
    assert.doesNotMatch(r.out, /People use version/);
    assert.equal(r.err, "");
  }
});

test("a version that cannot be read stops the run before anything changes; `status` says it and goes on", async () => {
  const at = behind(version({ ...SET, ...PLACE }), version({ ...SET, ...PLACE, PHD_FIRESTORE_DATABASE: "new-db", PHD_PUBLIC_URL: url() }));
  const denied = "PERMISSION_DENIED: Permission 'run.revisions.get' denied on resource (or it may not exist).";
  for (const step of [["--yes"], ["provision"], ["release"], ["configure"], ["finish"], ["uploads"]]) {
    const r = await deploy(step, { state: state({ ...at, revisionError: denied }) });
    stopped(r, `Stopped: Could not read version ${OLD} of phd-engineer, the one that people use (ERROR: (gcloud.run.revisions.describe) ${denied}). The deploy does not go on without it, because it keeps the database, the files and the address that this version has. Nothing was changed. Check that you can see it: gcloud run revisions describe ${OLD} --region us-central1 --project ${r.project}\n`);
    assert.equal(called(r, "services enable").length, 0);
  }
  const asked = await deploy(["status"], { state: state({ ...at, revisionError: denied }) });
  assert.equal(asked.code, 0, asked.err);
  assert.match(asked.err, /! Could not read version phd-engineer-00001-abc of phd-engineer, the one that people use \(.*\)\. The check asks the address that the newest one, phd-engineer-00002-xyz, has\.\n/);
  assert.match(asked.out, /✓ Database: answers/);
  // An answer that is no version is not taken for one.
  stopped(await deploy(["configure"], { state: state({ ...at, revisions: { [OLD]: { kind: "Revision" } } }) }), "the one that people use (gcloud's answer is not a description of it).");
});

test("what cannot be written back stops the run too: it is not left out without a word", async () => {
  const base: Env = { ...SET, ...PLACE };
  // The console begins with the settings of the newest version. Without a word on that, the way out would bring those into use.
  const others = (r: Run) => ` The console starts from the settings of the newest version, which people do not use. So give the other settings the values that ${OLD} has, too. This shows them: gcloud run revisions describe ${OLD} --region us-central1 --project ${r.project}\n`;
  await each([
    // The folder of the files, which this script never writes, is from a secret, has the sign that splits the list, or became a secret since.
    ["PHD_GCS_PREFIX", from("folder:1"), ""], ["PHD_GCS_PREFIX", from("folder:1"), "new"], ["PHD_GCS_PREFIX", "a@@PHD_MODE=local", "new"], ["PHD_GCS_PREFIX", "team", from("folder:1")],
    // The encryption key is a plain setting, and the newest version has another one, or none. It must not stand on a command line.
    ["PHD_SECRET", "a-key-that-somebody-typed", "another-key"], ["PHD_SECRET", "a-key-that-somebody-typed", ""],
  ] as const, async ([name, old, newest]) => {
    const at = behind(version({ ...base, [name]: old }), version({ ...base, [name]: newest }));
    for (const step of [["--yes"], ["provision"], ["configure"]]) {
      const r = await deploy(step, { state: state(at) });
      stopped(r, `Stopped: This script cannot write ${name} into a new version of phd-engineer as ${OLD} has it. Nothing was changed. Open the service in the Cloud Run console, give ${name} the value that ${OLD} has, then run this again.${others(r)}`);
      assert.ok(!(r.out + r.err + allCalls(r) + r.py).includes("a-key-that-somebody-typed"));
    }
    // This step writes nothing on the service.
    const uploads = await deploy(["uploads", "--bucket", "team-files"], { state: state(at) });
    assert.equal(uploads.code, 0, uploads.err);
  });
  // gcloud looks at the newest version when it refuses a plain setting in place of one from a secret.
  const people: Env = { ...base, PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "fire-other", PHD_FIREBASE_API_KEY: from("phd-engineer-firebase-api-key:latest") };
  for (const name of ["PHD_FIRESTORE_DATABASE", "PHD_GCS_BUCKET", "PHD_FIREBASE_PROJECT"]) {
    const r = await deploy(["configure"], { state: state(behind(version(people), version({ ...people, [name]: from("place:latest") }))) });
    stopped(r, `The running service reads ${name} from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed. Open the service in the Cloud Run console, make ${name} a plain variable with the same value, then run this again.${others(r)}`);
  }
});

// ── the traffic ──────────────────────────────────────────────────────────────────────────────

test("when a new version does not get all the traffic, the run says so before the question and in place of \"deployed\" and \"Done\"", async () => {
  const run = async (traffic: readonly unknown[], step: string[]) => {
    const status = { latestCreatedRevisionName: NEWEST, latestReadyRevisionName: NEWEST, traffic: [{ revisionName: NEWEST, percent: 100 }] };
    const r = await deploy(step, { state: state({ service: { spec: { template: version({ ...SET, ...PLACE, PHD_PUBLIC_URL: url() }), traffic }, status } }) });
    assert.equal(r.code, step.length ? 0 : 1, r.err);      // without a step it stops at the question, because nobody can answer here
    return r;
  };
  const said = (r: Run, percent: number, meaning: string) => `  ! ${meaning} The traffic of phd-engineer is fixed to versions that somebody chose, so a new one gets ${percent} percent of it. To give everybody the newest version, after this run: gcloud run services update-traffic phd-engineer --to-latest --region us-central1 --project ${r.project}\n`;
  const all = { latestRevision: true, percent: 100 }, candidate = { revisionName: OLD, tag: "candidate" };
  // Sent to the newest version by its name: people have it today, and the next one gets nothing.
  const byName = [{ revisionName: NEWEST, percent: 100 }], split = [{ latestRevision: true, percent: 10 }, { revisionName: NEWEST, percent: 90 }];
  await each([[byName, 0], [split, 10]] as const, async ([traffic, percent]) => {
    const shown = await run(traffic, []), finish = await run(traffic, ["finish"]);
    assert.equal(shown.err, `${said(shown, percent, "This run does not bring everybody the new version.")}\nStopped: Not a terminal. Pass --yes to confirm.\n`);
    assert.equal(finish.err, said(finish, percent, "The new settings are there, but not everybody gets them.") + said(finish, percent, "The checks above asked the version that people get, which may be an older one."));
    assert.doesNotMatch(finish.out, /✓ service points at|^Done$/m);
    assert.match(finish.out, /^Not everybody gets the new version yet$/m);
  });
  // The newest version gets everything, whichever it is. A candidate with an address of its own and no share changes nothing in that.
  await each([[all], [all, candidate], []], async (traffic) => {
    const shown = await run(traffic, []), finish = await run(traffic, ["finish"]);
    assert.doesNotMatch(shown.err + finish.err, /traffic/);
    assert.match(finish.out, /✓ service points at the database, the bucket and the secrets\n[^]*^Done$/m);
  });
  const fixed = await run(byName, ["release"]), free = await run([all, candidate], ["release"]);
  assert.ok(fixed.err.endsWith(said(fixed, 0, "The new version is there, but not everybody gets it.")), fixed.err);
  assert.doesNotMatch(fixed.out, /✓ deployed/);
  assert.match(free.out, /✓ deployed\n/);
  assert.doesNotMatch(free.err, /The traffic of/);
});

// ── a place that is not there ────────────────────────────────────────────────────────────────

test("a slip in the name of the new database or bucket stops the move: the data or the files cannot be in it", async () => {
  const at = state({ service: service({ ...SET, ...PLACE }) });
  await each([["--yes"], ["release"], ["configure"], ["finish"]], async (step) => {
    const r = await deploy([...step, "--database", "new-dbb", "--data-copied"], { state: at });
    stopped(r, `Stopped: There is no database "new-dbb" in ${r.project}, so the data cannot be in it. Nothing was changed. Look at the name: gcloud firestore databases list --project ${r.project} shows the ones that are there. How to make a new one and copy the data to it: deploy/README.md, "Moving to another database".\n`);
    assert.equal(called(r, "services enable").length, 0);
  });
  await each([["--yes"], ["provision"], ["release"], ["configure"], ["finish"]], async (step) => {
    const r = await deploy([...step, "--bucket", "new-filez", "--files-copied"], { state: { ...at, bucket: null } });
    stopped(r, `Stopped: There is no bucket gs://new-filez that your account can see, so the files cannot be in it. Nothing was changed. Look at the name: gcloud storage buckets list --project ${r.project} shows the ones that are there. To use a new one, make it and copy the files to it first.\n`);
    assert.equal(called(r, "services enable").length, 0);
  });
  // Right names go through. An S3 bucket cannot be looked for from here, and no Cloud Storage bucket is asked about then.
  const [data, files, s3, unknown] = await Promise.all([
    deploy(["configure", "--database", "new-db", "--data-copied"], { state: at }), deploy(["configure", "--bucket", "new-files", "--files-copied"], { state: at }),
    deploy(["configure", ...S3, "--files-copied"], { state: { ...at, bucket: null } }),
    deploy(["configure", "--database", "new-db", "--data-copied"], { state: { ...at, describeError: "PERMISSION_DENIED: Missing or insufficient permissions." } }),
  ]);
  for (const r of [data, files, s3]) assert.equal(r.code, 0, r.err);
  assert.equal(called(s3, "storage buckets describe").length, 0);
  stopped(unknown, 'Stopped: Could not tell whether Firestore database "new-db" exists');
});

test("open rules never send a dashboard whose data is somewhere to another, empty database", async () => {
  const at = { service: service({ ...SET, ...PLACE }) };
  const close = "1. When no web or mobile app uses this database, publish rules that let nobody in (allow read, write: if false;) in the Firebase console, under Databases & Storage, Firestore, Rules, and run again.\n    2. Once you have checked that none of the published rules match";
  const open = (database: string) => published(wrap("allow read: if true;"), database === "(default)" ? "cloud.firestore" : `cloud.firestore/${database}`);
  const second = dashboard("phd-engineer", { ...SET, PHD_GCS_BUCKET: "first-files" });
  for (const r of await Promise.all([
    deploy(["release"], { state: state(at), rules: open("team-db") }),
    deploy(["release", "--database", "new-db", "--data-copied"], { state: state(at), rules: open("new-db") }),
    deploy(["provision", "--database", "new-db"], { state: state(at), rules: open("new-db") }),
    // A second address of a dashboard: the data is in the first one's database.
    deploy(["provision", "--service", "second", "--database", "(default)", "--bucket", "first-files"], { state: state({ others: [second] }), rules: open("(default)") }),
  ])) {
    stopped(r, `\n  Two ways forward:\n    ${close}`);
    assert.doesNotMatch(r.err, /--database|free daily quota/);
  }
  // Rules that an earlier database of that name left behind: they can go, and the dashboard still has its data where it was.
  const left = await deploy(["provision", "--database", "fresh"], { state: state(at), rules: open("fresh") });
  stopped(left, "\n  Two ways forward:\n    1. If no web or mobile app uses them, delete them (the published rules named cloud.firestore/fresh), then run again:\n         gcloud auth print-access-token | ");
  assert.doesNotMatch(left.err, /--database/);
  // Nobody could read them: nothing is said about closing them.
  const unread = await deploy(["release", "--database", "new-db", "--data-copied"], { state: state({ ...at, token: "" }) });
  stopped(unread, "\n  Two ways forward:\n    1. Run again once the rules can be read. The reason is above.\n    2. ");
  // For a new dashboard another database is a way: it has no data yet.
  const fresh = await deploy(["provision"], { state: state({}), rules: open("(default)") });
  stopped(fresh, "\n    1. A separate database that only the app uses: run again with --database phd-engineer. Firestore's free daily quota covers one database of a project, as a rule the first one made in it.\n");
});

// ── settings with no value, and a service that somebody made by hand ─────────────────────────

test("a setting that is there with no value is one that is not set: it is no secret, and the run puts it right", async () => {
  const usual = { PHD_FIRESTORE_DATABASE: undefined, PHD_FIRESTORE_PREFIX: "phd", PHD_PUBLIC_URL: STABLE, PHD_GCS_BUCKET: "", PHD_OBJECTS_BACKEND: "gcs", PHD_IDENTITY: "" };
  await each(Object.entries(usual), async ([name, value]) => {
    const env: Env = { ...SET, [name]: "" };
    // gcloud shows the name alone. The value may be there too, and it may be a space.
    for (const written of [version(env), version({ ...env, [name]: " " })]) {
      const r = await deploy(["configure"], { state: state({ service: { spec: { template: written } } }) });
      assert.equal(outcome(r, env)[name], name === "PHD_GCS_BUCKET" ? `${r.project}-phd-files` : value, name);
      assert.equal(r.err, "");
    }
  });
  // This is the run that Settings → Cloud asks for when the address is empty.
  const address = await deploy(["configure", "--url", url()], { state: state({ service: service({ ...SET, PHD_PUBLIC_URL: "" }) }) });
  assert.equal(outcome(address, SET).PHD_PUBLIC_URL, url());
  // Beside another dashboard the data stays in (default), too.
  const team = dashboard("team-dash", { ...SET, PHD_FIRESTORE_DATABASE: "" }), first = dashboard("phd-engineer", { ...SET, PHD_GCS_BUCKET: "first-files", PHD_FIRESTORE_DATABASE: "first-db" });
  const beside = await deploy(["configure", "--service", "team-dash"], { state: state({ service: team, others: [first] }) });
  assert.equal(outcome(beside, { ...SET, PHD_FIRESTORE_DATABASE: "" }).PHD_FIRESTORE_DATABASE, undefined);
  assert.equal(beside.err, "");
  // The screen names no list and no sign-in that is not there, and an empty folder is the top of the bucket.
  const shown = await deploy([], { state: state({ service: service({ ...SET, PHD_ALLOWED_EMAILS: "", GOOGLE_OAUTH_CLIENT_ID: "" }) }) });
  assert.match(shown.out, /Allow-list {3}none — only people you invite can join\n/);
  assert.match(shown.out, /Google {7}off\n/);
  const uploads = await deploy(["uploads"], { state: state({ service: service({ ...SET, PHD_GCS_PREFIX: "" }) }) });
  assert.match(uploads.out, /the bucket clears what is older than a day under skills\/staging\/ /);
  // An S3 store without the name of its bucket is not taken for Cloud Storage.
  stopped(await deploy(["configure"], { state: state({ service: service({ PHD_MODE: "hosted", PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "", PHD_S3_ENDPOINT: "https://s3.example.com" }) }) }), "--objects s3 needs --s3-bucket");
});

test("a plain setting, also an empty one, gives way to the secret that this run writes there", async () => {
  // Settings → Cloud sends people here when the key or the scheduler's secret is empty. A service made by hand has plain ones.
  const env: Env = { ...SET, PHD_SECRET: "", PHD_CRON_SECRET: "", PHD_SETUP_CODE: "made-by-hand" };
  const r = await deploy(["configure"], { state: state({ service: service(env) }) });
  assert.deepEqual(only(outcome(r, env), "PHD_SECRET", "PHD_CRON_SECRET", "PHD_SETUP_CODE"), [from("phd-engineer-secret:latest"), from("phd-engineer-cron-secret:latest"), from("phd-engineer-setup-code:latest")]);
});

test("a dashboard that was made by hand keeps its database and its size, also beside another one", async () => {
  const size = { memory: "2Gi", cpu: "1", requests: 12, max: "9" };
  const first = dashboard("phd-engineer", { ...SET, PHD_GCS_BUCKET: "first-files", PHD_FIRESTORE_DATABASE: "first-db" });
  for (const [env, others] of [[{ PHD_GCS_BUCKET: "team-files" }, [first]], [{ PHD_GCS_BUCKET: "team-files" }, []], [{ PHD_S3_BUCKET: "team", PHD_S3_ENDPOINT: "https://s3.example.com" }, [first]]] as [Env, unknown[]][]) {
    const at = state({ service: dashboard("team-dash", env, { size }), others, secrets: ["team-dash-secret", "team-dash-setup-code", "team-dash-cron-secret", "team-dash-s3-access-key-id", "team-dash-s3-secret-access-key"] });
    const r = await deploy(["configure", "--service", "team-dash"], { state: at });
    assert.deepEqual(only(outcome(r, env), "PHD_FIRESTORE_DATABASE", "PHD_FIRESTORE_PREFIX", ...Object.keys(env)), [undefined, "phd", ...Object.values(env)]);
    assert.deepEqual(["--memory", "--concurrency", "--max-instances"].map((f) => settingsOf(r).value(f)), ["2Gi", "12", "9"]);
    const shown = await deploy(["--service", "team-dash"], { state: at });
    assert.match(shown.out, /Database {5}Firestore "\(default\)" /);
    assert.doesNotMatch(shown.out, /a database and files of its own/);
    // Its data is not left behind without a word, either.
    stopped(await deploy(["configure", "--service", "team-dash", "--database", "new-db"], { state: at }), 'The running service keeps its data in database "(default)"');
  }
});

// ── the encryption key ───────────────────────────────────────────────────────────────────────

test("the encryption key stays the one that the service reads: its secret, its version and its project", async () => {
  const pinned: Env = { ...SET, ...PLACE, PHD_SECRET: from("team-key:1") };
  const at = state({ service: service(pinned), secrets: ["team-key", ...SECRETS.slice(1)] });
  const [configure, provision] = await Promise.all([deploy(["configure"], { state: at }), deploy(["provision"], { state: at })]);
  assert.deepEqual(outcome(configure, pinned).PHD_SECRET, from("team-key:1"));
  assert.equal(provision.code, 0, provision.err);
  assert.equal(called(provision, "secrets add-iam-policy-binding team-key").length, 1);

  // Of another project, and one that stands on the service itself. This run writes neither, and makes no secret that nobody uses.
  const elsewhere = "projects/987654321098/secrets/central-key";
  for (const [env, more, says] of [
    [{ ...SET, ...PLACE, PHD_SECRET: from("secret-1f:3") }, { aliases: `secret-0a:projects/1/secrets/x,secret-1f:${elsewhere}` }, `the encryption secret is one of another project, ${elsewhere}. This script gives no access there: phd-engineer@`],
    [{ ...SET, ...PLACE, PHD_SECRET: "a-key-that-somebody-typed" }, {}, "the encryption key stays as it is: PHD_SECRET is a plain setting on the service"],
  ] as [Env, More, string][]) {
    const there = state({ service: service(env, more), secrets: SECRETS.slice(1) });
    const [written, made] = await Promise.all([deploy(["configure"], { state: there }), deploy(["provision"], { state: there })]);
    assert.deepEqual(outcome(written, env).PHD_SECRET, env.PHD_SECRET);
    assert.equal(made.code, 0, made.err);
    assert.equal(called(made, "secrets create").length, 0);
    assert.ok(made.out.includes(says), made.out);
    for (const r of [written, made]) assert.ok(!(r.out + r.err + allCalls(r) + r.py).includes("a-key-that-somebody-typed"));
  }
});

test("the key of the version that people use wins over the one of a version that never started", async () => {
  const people: Env = { ...SET, ...PLACE, PHD_SECRET: from("team-key:2") };
  const elsewhere = "projects/987654321098/secrets/central-key";
  for (const newest of [{ ...people, PHD_SECRET: from("other-key:latest") }, { ...people, PHD_SECRET: "typed" }, { ...SET, ...PLACE }] as Env[]) {
    assert.deepEqual(outcome(await deploy(["configure"], { state: state(behind(version(people), version(newest))) }), newest).PHD_SECRET, from("team-key:2"));
  }
  // Of another project: then it has to be written, in the words that gcloud takes.
  const alias = version({ ...people, PHD_SECRET: from("secret-1f:3") }, { aliases: `secret-1f:${elsewhere}` }), other: Env = { ...people, PHD_SECRET: from("other-key:latest") };
  assert.deepEqual(outcome(await deploy(["configure"], { state: state(behind(alias, version(other))) }), other).PHD_SECRET, from(`${elsewhere}:3`));
  // A plain key was put in a secret, and that version did not start because the service may not read it yet. This run lets it.
  const typed = version({ ...people, PHD_SECRET: "typed" });
  const secrets = ["moved-key", ...SECRETS.slice(1)], local = behind(typed, version({ ...people, PHD_SECRET: from("moved-key:latest") }));
  assert.deepEqual(called(await deploy(["provision"], { state: state({ ...local, secrets }) }), "secrets add-iam-policy-binding moved-key").length, 1);
  const far = await deploy(["provision"], { state: state({ ...behind(typed, version({ ...people, PHD_SECRET: from("secret-1f:3") }, { aliases: `secret-1f:${elsewhere}` })), secrets: SECRETS.slice(1) }) });
  assert.equal(called(far, "secrets create").length, 0);
  assert.ok(far.out.includes(`the encryption secret is one of another project, ${elsewhere}.`), far.out);
  // Nobody has compared the two. With another key in the secret everybody would be signed out.
  const said = `! ${OLD} has the encryption key as a plain setting (PHD_SECRET), and ${NEWEST} reads it from a secret. A new version reads it from there too. Make sure first that the secret holds the same key.`;
  const update = await deploy(["configure"], { state: state({ ...local, secrets }) });
  assert.equal(update.code, 0, update.err);
  assert.equal(update.err.split(said).length, 2, update.err);
  const same = await deploy(["configure"], { state: state(behind(version(people), version({ ...people, PHD_SECRET: from("other-key:latest") }))) });
  assert.doesNotMatch(same.err, /encryption key/);
});

test("an allow-list or a client that is read from a secret: it is taken off as well, and another one in its place stops before anything changes", async () => {
  const env: Env = { ...SET, PHD_ALLOWED_EMAILS: from("team-list:latest") }, at = { state: state({ service: service(env) }) };
  const [off, kept, other] = await Promise.all([deploy(["configure", "--allowed-emails", ""], at), deploy(["configure"], at), deploy(["--yes", "--allowed-emails", "@acme.com"], at)]);
  assert.equal(outcome(off, env).PHD_ALLOWED_EMAILS, undefined);
  assert.deepEqual(outcome(kept, env).PHD_ALLOWED_EMAILS, from("team-list:latest"));
  const said = (name: string) => `Stopped: The running service reads ${name} from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed.`;
  stopped(other, said("PHD_ALLOWED_EMAILS"));
  await each(["GOOGLE", "GITHUB"], async (provider) => {
    const id = `${provider}_OAUTH_CLIENT_ID`, client: Env = { ...SET, [id]: from("team-client:latest") };
    const secrets = [...SECRETS, `phd-engineer-${provider.toLowerCase()}-oauth-secret`], there = state({ service: service(client), secrets });
    stopped(await deploy(["--yes"], { state: there, env: { [id]: "1234-abc.apps.googleusercontent.com" } }), said(id));
    assert.equal(outcome(await deploy(["configure", "--remove-sign-in", provider.toLowerCase()], { state: there }), client)[id], undefined);
  });
});

test("a second address gets the first one's key, also when its service is there already", async () => {
  const args = ["--service", "second", "--database", "team-db", "--bucket", "team-files"], env = { PHD_FIRESTORE_PREFIX: "acme" };
  const first = (key: Env[string], more?: More) => [dashboard("phd-engineer", { ...SET, ...PLACE, PHD_SECRET: key }, more)];
  const bare = dashboard("second", {}), secrets = ["phd-engineer-secret", "second-setup-code", "second-cron-secret"];
  for (const there of [bare, null]) {
    const at = state({ service: there, others: first(from("phd-engineer-secret:4")), secrets });
    const [configure, provision] = await Promise.all([deploy(["configure", ...args], { state: at, env }), deploy(["provision", ...args], { state: at, env })]);
    assert.deepEqual(outcome(configure, {}).PHD_SECRET, from("phd-engineer-secret:4"));
    assert.equal(provision.code, 0, provision.err);
    assert.equal(called(provision, "secrets create").length, 0);
    assert.equal(called(provision, "secrets add-iam-policy-binding phd-engineer-secret").length, 1);
  }
  // One of another project goes along by its full name.
  const elsewhere = "projects/987654321098/secrets/central-key";
  const far = await deploy(["configure", ...args], { state: state({ service: bare, others: first(from("secret-1f:3"), { aliases: `secret-1f:${elsewhere}` }), secrets }), env });
  assert.deepEqual(outcome(far, {}).PHD_SECRET, from(`${elsewhere}:3`));
  // A key that stands on the first service itself is not passed on: with a new one here, saved Git accounts would not open.
  const typed = await deploy(["configure", ...args], { state: state({ service: bare, others: first("a-key-that-somebody-typed"), secrets }), env });
  stopped(typed, "Stopped: second is to be the same dashboard as phd-engineer (us-central1), so it needs the same encryption key. phd-engineer has its key as a plain setting (PHD_SECRET), and this script passes on only one that is in Secret Manager. Nothing was changed.");
  assert.ok(!(typed.out + typed.err + typed.py).includes("a-key-that-somebody-typed"));
  // A second address that has a key keeps it.
  const own: Env = { ...SET, ...PLACE, PHD_SECRET: from("second-secret:latest") };
  const kept = await deploy(["configure", ...args], { state: state({ service: dashboard("second", own), others: first(from("phd-engineer-secret:4")), secrets: ["second-secret", ...secrets] }), env });
  assert.deepEqual(outcome(kept, own).PHD_SECRET, from("second-secret:latest"));
});

// ── a setting from a secret, a database of another project, a slip in the sign-in ────────────

test("a bucket or a store whose name is from a secret stops the run at once, with a way that works", async () => {
  const s3: Env = { ...PLACE, PHD_MODE: "hosted", PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "acme-files", PHD_S3_ENDPOINT: "https://innoida.utho.io" };
  await each([
    ["PHD_GCS_BUCKET", { ...SET, ...PLACE }, []], ["PHD_GCS_BUCKET", { ...SET, ...PLACE }, ["--bucket", "team-files", "--files-copied"]],
    ["PHD_OBJECTS_BACKEND", { ...SET, ...PLACE }, []], ["PHD_OBJECTS_BACKEND", { ...SET, ...PLACE }, ["--objects", "gcs", "--files-copied"]],
    ["PHD_S3_BUCKET", s3, []], ["PHD_S3_ENDPOINT", s3, [...S3, "--files-copied"]],
  ] as [string, Env, string[]][], async ([name, env, args]) => {
    for (const step of [["--yes"], ["provision"], ["configure"]]) {
      const r = await deploy([...step, ...args], { state: state({ service: service({ ...env, [name]: from("place:latest") }) }) });
      stopped(r, `Stopped: The running service reads ${name} from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed. Open the service in the Cloud Run console, make ${name} a plain variable with the same value, then run this again.\n`);
      assert.equal(called(r, "services enable").length, 0);
    }
  });
  // Nothing plain is written there: the rule for the bucket, and the move to the other kind of store.
  const hidden: Env = { ...SET, ...PLACE, PHD_GCS_BUCKET: from("place:latest") };
  const [uploads, store, moved, back] = await Promise.all([
    deploy(["uploads", "--bucket", "team-files"], { state: state({ service: service(hidden) }) }),
    deploy(["uploads", "--objects", "gcs"], { state: state({ service: service({ ...SET, ...PLACE, PHD_OBJECTS_BACKEND: from("place:latest") }) }) }),
    deploy(["configure", ...S3, "--files-copied"], { state: state({ service: service(hidden) }) }),
    deploy(["configure", "--objects", "gcs", "--bucket", "team-files", "--files-copied"], { state: state({ service: service({ ...s3, PHD_S3_BUCKET: from("place:latest") }) }) }),
  ]);
  for (const r of [uploads, store]) { assert.equal(r.code, 0, r.err); assert.ok(called(r, "storage buckets update gs://team-files").length > 0); }
  assert.deepEqual(only(outcome(moved, hidden), "PHD_OBJECTS_BACKEND", "PHD_GCS_BUCKET", "PHD_S3_BUCKET"), ["s3", undefined, "acme-files"]);
  assert.deepEqual(only(outcome(back, { ...s3, PHD_S3_BUCKET: from("place:latest") }), "PHD_OBJECTS_BACKEND", "PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT"), ["gcs", "team-files", undefined, undefined]);
});

test("a database of another project is not left behind without a word", async () => {
  const away: Env = { ...SET, ...PLACE, PHD_GCP_PROJECT: "acme-data" }, at = state({ service: service(away) });
  for (const [step, env] of [[["--yes"], away], [["release"], away], [["configure"], away], [["finish"], { ...SET, ...PLACE, GOOGLE_CLOUD_PROJECT: "acme-data" }]] as [string[], Env][]) {
    const r = await deploy(step, { state: state({ service: service(env) }) });
    stopped(r, `Stopped: The running service keeps its data in database "team-db" (collections "acme_…") of the project acme-data. This run would point it at database "team-db" (collections "acme_…") of the project ${r.project}, where that data is not: people would find an empty dashboard, and the daily clean-up would delete the files that belong to the old data, for good. Nothing was changed.\n  To keep the data where it is: this script cannot update the service then, because it sets up only the project that it deploys to. These two commands bring the new version of the app and change no setting:\n    node "`);
    assert.match(r.err, new RegExp(`\\n {4}gcloud run deploy phd-engineer --source ".*" --region us-central1 --project ${r.project}\\n {2}To move it: copy the data first `));
    assert.equal(called(r, "services enable").length, 0);
  }
  // Those commands take the settings of the newest version. When people use an older one, they would do the harm.
  const stuck = await deploy(["configure"], { state: state(behind(version(away), version({ ...SET, ...PLACE, PHD_GCP_PROJECT: "acme-1" }))) });
  stopped(stuck, "because it sets up only the project that it deploys to.\n  To move it: ");
  assert.doesNotMatch(stuck.err, /gcloud run deploy/);

  const [moved, prepared, hidden] = await Promise.all([
    deploy(["configure", "--data-copied"], { state: at }), deploy(["provision", "--database", "new-db"], { state: at }),
    deploy(["configure"], { state: state({ service: service({ ...away, PHD_GCP_PROJECT: from("place:latest") }) }) }),
  ]);
  assert.equal(outcome(moved, away).PHD_GCP_PROJECT, moved.project);
  assert.match(moved.err, /the service moves from database "team-db" \(collections "acme_…"\) of the project acme-data to database "team-db" \(collections "acme_…"\) of the project acme-\d+ \(--data-copied\)/);
  // The database to copy to is made. One here that has the name of the old one belongs to somebody else.
  assert.equal(prepared.code, 0, prepared.err);
  assert.deepEqual(granted(prepared), ["new-db"]);
  stopped(hidden, "The running service reads PHD_GCP_PROJECT from a secret, which this script cannot see");
  // The deploy's own project, by its number too, is no other one.
  for (const own of [NUMBER, ""]) {
    const same = await deploy(["configure"], { state: state({ service: service({ ...away, PHD_GCP_PROJECT: own }) }) });
    assert.equal(outcome(same, away).PHD_GCP_PROJECT, same.project);
    assert.equal(same.err, "");
  }
});

test("a slip in PHD_IDENTITY does not lose the Firebase project that keeps the passwords", async () => {
  const google = { status: 404, body: { error: { code: 404, message: "CONFIGURATION_NOT_FOUND", status: "NOT_FOUND" } } };
  const config = { status: 200, body: { signIn: { email: { enabled: true } }, authorizedDomains: ["phd.example.com"], emailPrivacyConfig: { enableImprovedEmailPrivacy: true } } };
  for (const [i, identity] of ["firbase", undefined].entries()) {
    const project = `fire-other-${i}`, env: Env = { ...SET, ...PLACE, PHD_FIREBASE_PROJECT: project, PHD_FIREBASE_API_KEY: from("phd-engineer-firebase-api-key:latest"), ...(identity && { PHD_IDENTITY: identity }) };
    const at = { state: state({ service: service(env), secrets: [...SECRETS, "phd-engineer-firebase-api-key"] }), identity: () => ({ project, config, google }) };
    const r = await deploy(["configure", "--identity", "firebase"], at);
    assert.deepEqual(only(outcome(r, env), "PHD_IDENTITY", "PHD_FIREBASE_PROJECT"), ["firebase", project]);
    const shown = await deploy(["--identity", "firebase"], at);
    assert.ok(shown.out.includes(`Sign-in      Firebase Authentication (project ${project}): email and password;`), shown.out);
    // Another project is taken when the person names it.
    const named = await deploy(["--identity", "firebase", "--firebase-project", "fire-named"], at);
    assert.ok(named.out.includes("Firebase Authentication (project fire-named)"), named.out);
  }
});

test("data in another project is another place, also when the names there are the same", async () => {
  const databases = { "(default)": "FIRESTORE_NATIVE", other: "FIRESTORE_NATIVE", team: "FIRESTORE_NATIVE" } as const;
  const far = { ...SET, PHD_GCP_PROJECT: "far-away", PHD_PUBLIC_URL: STABLE };

  // By their names alone, the places before and after are the same, and a harmful pair would only be warned about as an old one.
  const pair = await deploy(["configure", "--data-copied"], { state: state({
    databases, service: service({ ...far, PHD_GCS_BUCKET: "acme-2-phd-files" }),
    others: [dashboard("team-dash", { ...SET, PHD_GCS_BUCKET: "acme-2-phd-files", PHD_FIRESTORE_DATABASE: "team" })],
  }) });
  assert.equal(pair.code, 1, pair.err);
  assert.match(pair.err, /team-dash \(us-central1\) keeps its files in gs:\/\/acme-2-phd-files too/);
  assert.equal(called(pair, "run services update").length, 0);

  // Somebody gave the account its access in that project by hand, so there is no grant here to take away.
  const moved = await deploy(["configure", "--database", "other", "--data-copied"], { state: state({
    databases, service: service({ ...far, PHD_FIRESTORE_DATABASE: "team", PHD_GCS_BUCKET: "acme-1-phd-files" }),
  }) });
  assert.equal(moved.code, 0, moved.err);
  assert.doesNotMatch(moved.err, /remove-iam-policy-binding/);
});
