import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { NUMBER, OWN_BUCKET, called, deploy, nothingWritten, settingsOf, type State } from "./secDeploy2Harness";

/*
  Running deploy/deploy.sh again keeps what the dashboard has (#card1998).

  >>> WHY: Settings → Cloud sends people to this command and says that it is safe to repeat. A run without --database pointed the
  dashboard at the empty (default) database, and the next clean-up found every picture in the bucket unused. A run without --url
  put the run.app address in place of the person's own domain. Neither said a word.
*/

/** A service as `gcloud run services describe --format=json` shows it. A value of null is read from a secret. */
const running = (env: Record<string, string | null>, size?: { memory: string; requests: number; min?: string; max?: string }) => ({
  spec: { template: {
    metadata: { annotations: { ...(size?.min && { "autoscaling.knative.dev/minScale": size.min }), ...(size?.max && { "autoscaling.knative.dev/maxScale": size.max }) } },
    spec: {
      ...(size && { containerConcurrency: size.requests }),
      containers: [{
        env: Object.entries(env).map(([name, value]) => (value === null ? { name, valueFrom: { secretKeyRef: { name: `s-${name}`, key: "latest" } } } : { name, value })),
        ...(size && { resources: { limits: { cpu: "1", memory: size.memory } } }),
      }],
    },
  } },
});
const PLACE = { PHD_FIRESTORE_DATABASE: "team-db", PHD_FIRESTORE_PREFIX: "acme", PHD_PUBLIC_URL: "https://phd.example.com" };
const SET = { PHD_MODE: "hosted", PHD_OBJECTS_BACKEND: "gcs", PHD_GCS_BUCKET: "acme-files" };
const STABLE = `https://phd-engineer-${NUMBER}.us-central1.run.app`;
const state = (service: unknown, more: Partial<State> = {}): Partial<State> => ({
  databases: { "(default)": "FIRESTORE_NATIVE", "team-db": "FIRESTORE_NATIVE", other: "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET, service, ...more,
});
const has = (env: string, name: string) => env.split("@@").find((e) => e.startsWith(`${name}=`))?.slice(name.length + 1);
const size = (s: ReturnType<typeof settingsOf>) => ["--memory", "--concurrency", "--min-instances", "--max-instances"].map((f) => s.value(f));

test("a run that names nothing keeps the database, the prefix, the address and the size", async () => {
  const service = running({ ...SET, ...PLACE }, { memory: "4Gi", requests: 12, min: "1", max: "7" });
  const [configure, release, shown] = await Promise.all([deploy(["configure"], { state: state(service) }), deploy(["release"], { state: state(service) }), deploy([], { state: state(service) })]);
  for (const [r, words] of [[configure, "run services update"], [release, "run deploy"]] as const) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r, words);
    for (const [name, value] of Object.entries(PLACE)) assert.equal(has(s.env, name), value);
    assert.equal(s.removeEnv, undefined);
    assert.equal(s.removeSecrets, undefined);
    assert.deepEqual(size(s), ["4Gi", "12", "1", "7"]);
    assert.doesNotMatch(r.err, /moves from/);
    // The database that is kept is the one whose rules were read.
    assert.deepEqual(r.seen.map((q) => q.url.split("/releases/")[1]), ["cloud.firestore/team-db"]);
    assert.equal(called(r, "run services describe").length, 1, "one answer for every question about what it has");
  }
  // Said before the question, too.
  assert.match(shown.out, /Service {6}phd-engineer {2}→ {2}https:\/\/phd\.example\.com\n/);
  assert.match(shown.out, /Database {5}Firestore "team-db" .*start with "acme_"/);
  assert.match(shown.out, /Scale {8}1 to 7 instances, 4Gi each, at most 12 requests at a time on each/);
  nothingWritten(shown);
});

test("what a run names wins, and a move to another place is said before anything changes", async () => {
  const service = running({ ...SET, ...PLACE }, { memory: "4Gi", requests: 12, min: "1", max: "7" });
  const env = { PHD_FIRESTORE_DATABASE: "other", PHD_FIRESTORE_PREFIX: "beta", PHD_PUBLIC_URL: "https://new.example.com/", PHD_MEMORY: "2Gi", PHD_CONCURRENCY: "20", PHD_MIN_INSTANCES: "0", PHD_MAX_INSTANCES: "2" };
  const [flags, shell, back, shown, prepared] = await Promise.all([
    deploy(["configure", "--database", "other", "--url", "https://new.example.com/", "--memory", "2Gi", "--concurrency", "20", "--min-instances", "0", "--max-instances", "2"], { state: state(service) }),
    deploy(["configure"], { state: state(service), env }),
    deploy(["configure", "--database", "(default)"], { state: state(service) }),
    deploy(["--database", "other"], { state: state(service) }),
    deploy(["provision", "--database", "other"], { state: state(service) }),
  ]);
  for (const [r, prefix] of [[flags, "acme"], [shell, "beta"]] as const) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r);
    assert.deepEqual([has(s.env, "PHD_FIRESTORE_DATABASE"), has(s.env, "PHD_FIRESTORE_PREFIX"), has(s.env, "PHD_PUBLIC_URL")], ["other", prefix, "https://new.example.com"]);
    assert.deepEqual(size(s), ["2Gi", "20", "0", "2"]);
    assert.match(r.err, /The service moves from database "team-db" to "other"\. Nothing is copied: people then see what is in the new place, and what the dashboard has now stays in the old one\./);
    assert.equal(/moves from the collections that start with "acme_" to those that start with "beta_"/.test(r.err), prefix === "beta");
  }
  assert.equal(back.code, 0, back.err);
  assert.equal(settingsOf(back).removeEnv, "PHD_FIRESTORE_DATABASE");
  assert.equal(has(settingsOf(back).env, "PHD_FIRESTORE_DATABASE"), undefined);
  assert.match(back.err, /The service moves from database "team-db" to "\(default\)"\./);
  assert.equal(shown.err.match(/moves from database/g)?.length, 1);
  nothingWritten(shown);
  // This step makes the database and leaves the service where it is.
  assert.equal(prepared.code, 0, prepared.err);
  assert.doesNotMatch(prepared.err, /moves from/);
});

test("a region that is left out is the one where the dashboard runs, so no second one is made beside it", async () => {
  const at = (r: Awaited<ReturnType<typeof deploy>>) => { const c = called(r, "run services update")[0]; return c?.[c.indexOf("--region") + 1]; };
  const run = (regions: string[]) => deploy(["configure", "--region", ""], { state: state(running({ ...SET, ...PLACE }), { regions }) });
  const [one, none, two] = await Promise.all([run(["asia-south1"]), run([]), run(["asia-south1", "us-central1"])]);
  assert.equal(one.code, 0, one.err);
  assert.deepEqual([at(one), at(none)], ["asia-south1", "us-central1"]);
  assert.equal(two.code, 1);
  assert.match(two.err, /Stopped: phd-engineer runs in more than one region: asia-south1, us-central1\. Say which one this run is for: --region\./);
  nothingWritten(two);
});

test("a new service, and one that the Cloud Run button has just made, get the defaults", async () => {
  const [fresh, button, older] = await Promise.all([
    deploy(["configure"], { state: state(null) }),
    // The button's own numbers, and none of this script's settings yet.
    deploy(["configure"], { state: state(running({}, { memory: "2Gi", requests: 80, max: "100" })) }),
    // Set up by this script, on (default), with the numbers it always gave.
    deploy(["configure"], { state: state(running({ ...SET, PHD_FIRESTORE_PREFIX: "phd", PHD_PUBLIC_URL: STABLE }, { memory: "1Gi", requests: 40, max: "3" })) }),
  ]);
  for (const r of [fresh, button, older]) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r);
    assert.deepEqual([has(s.env, "PHD_FIRESTORE_PREFIX"), has(s.env, "PHD_PUBLIC_URL"), s.removeEnv], ["phd", STABLE, "PHD_FIRESTORE_DATABASE"]);
    assert.deepEqual(size(s), ["1Gi", "40", "0", "3"]);
    assert.doesNotMatch(r.err, /moves from/);
  }
});

test("a service that cannot be read stops the run: it is never taken for a new one", async () => {
  const denied = "PERMISSION_DENIED: Permission 'run.services.get' denied on resource 'namespaces/acme/services/phd-engineer' (or resource may not exist).";
  for (const step of [[], ["provision"], ["release"], ["configure"], ["finish"], ["uploads"]]) {
    const r = await deploy([...step, "--yes"], { state: state(running({ ...SET, ...PLACE }), { serviceError: denied }) });
    assert.equal(r.code, 1, step[0]);
    assert.match(r.err, /Stopped: Could not read the service phd-engineer in us-central1 \(ERROR: \(gcloud\.run\.services\.describe\) PERMISSION_DENIED: .*\)\. .* Nothing was changed\./);
    nothingWritten(r);
  }
  // Before step 1 the API is still off in a new project. There is no service then.
  const off = "PERMISSION_DENIED: Cloud Run Admin API has not been used in project 1 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/run.googleapis.com/overview?project=1 then retry.";
  const first = await deploy(["provision"], { state: state(null, { serviceError: off }) });
  assert.equal(first.code, 0, first.err);
});

test("a setting that is read from a secret is not guessed, and half an address is not written again", async () => {
  for (const name of Object.keys(PLACE)) {
    const r = await deploy(["configure"], { state: state(running({ ...SET, ...PLACE, [name]: null })) });
    assert.equal(r.code, 1, name);
    assert.ok(r.err.includes(`The running service reads ${name} from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed.`), r.err);
    nothingWritten(r);
  }
  // Going back to (default) only takes the setting off, which works for one from a secret too.
  const back = await deploy(["configure", "--database", "(default)"], { state: state(running({ ...SET, ...PLACE, PHD_FIRESTORE_DATABASE: null })) });
  assert.equal(back.code, 0, back.err);
  assert.equal(settingsOf(back).removeSecrets, "PHD_FIRESTORE_DATABASE");
  assert.match(back.err, /moves from a database whose name is read from a secret to "\(default\)"/);
  for (const half of ["phd.example.com", "https://phd.example.com/app", "https://phd.example.com@@PHD_MODE=local"]) {
    const service = running({ ...SET, ...PLACE, PHD_PUBLIC_URL: half }), r = await deploy(["configure"], { state: state(service) });
    assert.equal(r.code, 1, half);
    assert.ok(r.err.includes(`Stopped: The running service names "${half}" as the address people use (PHD_PUBLIC_URL)`), r.err);
    assert.ok(r.err.includes(`Say the right one: --url https://phd.example.com, or --url ${STABLE} for the one that Cloud Run gave it.`), r.err);
    nothingWritten(r);
    const said = await deploy(["configure", "--url", "https://phd.example.com"], { state: state(service) });
    assert.equal(has(settingsOf(said).env, "PHD_PUBLIC_URL"), "https://phd.example.com");
  }
});

// ── an address that does not answer ──────────────────────────────────────────────────────────

let server: Server;
const url = () => { const a = server.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };
before(async () => {
  server = createServer((req, res) => { res.end(req.url?.startsWith("/api/cron/setup") ? JSON.stringify({ ok: true, checks: [{ state: "ok", label: "Database", detail: "answers" }] }) : "{}"); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
});
after(() => { server?.close(); });
const SILENT = "http://127.0.0.1:9";      // nobody listens there

test("the dashboard's own address stays when it does not answer for a moment, and the check asks the service itself", async () => {
  const service = running({ ...SET, ...PLACE, PHD_PUBLIC_URL: SILENT });
  for (const step of ["finish", "status"]) {
    const r = await deploy([step], { state: state(service, { reportedUrl: url() }) });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /✓ Database: answers/);
    assert.equal(r.err.split(`${SILENT} does not answer, and people sign in there. The dashboard itself runs: ${url()} answers.`).length, 2, "said once");
    const written = called(r, "run services update").map((c) => c[c.indexOf("--update-env-vars") + 1]);
    assert.deepEqual(written.map((env) => has(env.replace("^@@^", ""), "PHD_PUBLIC_URL")), step === "finish" ? [SILENT] : []);
    // The job of the clean-up calls the address that answers.
    assert.deepEqual(called(r, "scheduler jobs create").map((c) => c[c.indexOf("--uri") + 1]), step === "finish" ? [`${url()}/api/cron/housekeeping`] : []);
  }
});

test("a new address that does not answer yet is not used: the dashboard goes back to the one it had", async () => {
  const had = running({ ...SET, ...PLACE, PHD_PUBLIC_URL: url() });
  const r = await deploy(["finish", "--url", SILENT], { state: state(had, { reportedUrl: "http://127.0.0.1:10" }) });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes(`${SILENT} does not answer; using ${url()}. Once it answers, run this again with --url ${SILENT}`), r.err);
  assert.equal(called(r, "run services update").at(-1)?.at(-1), `PHD_PUBLIC_URL=${url()}`);
  // Half an address is no way back, although curl would find something there.
  const half = await deploy(["finish", "--url", SILENT], { state: state(running({ ...SET, ...PLACE, PHD_PUBLIC_URL: url().slice("http://".length) }), { reportedUrl: url() }) });
  assert.equal(half.code, 0, half.err);
  assert.equal(called(half, "run services update").at(-1)?.at(-1), `PHD_PUBLIC_URL=${url()}`);
  // `status` only asks. It changes nothing on the service, whatever it finds.
  const asked = await deploy(["status", "--url", SILENT], { state: state(had) });
  assert.equal(asked.code, 0, asked.err);
  assert.ok(asked.err.includes(`${SILENT} does not answer. The dashboard itself runs: ${url()} answers.`), asked.err);
  assert.equal(called(asked, "run services update").length, 0);
});

test("the line that a run ends with updates this dashboard, and not the one with the usual name (#card1999)", async () => {
  for (const [args, line] of [[[], "us-central1 --yes"], [["--service", "second"], "us-central1 --service second --yes"]] as const) {
    const r = await deploy(["finish", "--url", url(), ...args], { state: state(null, { secrets: ["second-secret", "second-setup-code", "second-cron-secret", "phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"] }) });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(`Update later:  git pull && ./deploy/deploy.sh --project ${r.project} --region ${line}\n`), r.out);
  }
});

test("`status` and `uploads` use the dashboard's own address, and `status` answers for a service whose settings make no sense", async () => {
  const own = await deploy(["uploads"], { state: state(running({ ...SET, ...PLACE })) });
  assert.equal(own.code, 0, own.err);
  assert.deepEqual((own.state.bucket as { cors: { origin: string[] }[] }).cors.map((c) => c.origin), [["https://phd.example.com"]]);
  const hidden = await deploy(["uploads"], { state: state(running({ ...SET, ...PLACE, PHD_PUBLIC_URL: null })) });
  assert.equal(hidden.code, 1);
  assert.match(hidden.err, /reads its address \(PHD_PUBLIC_URL\) from a secret, which this script cannot see\. Pass it: --url/);
  const good = await deploy(["status"], { state: state(running({ ...SET, ...PLACE, PHD_PUBLIC_URL: url() })) });
  assert.equal(good.code, 0, good.err);
  for (const service of [running({ ...SET, PHD_FIRESTORE_DATABASE: null, PHD_FIRESTORE_PREFIX: null, PHD_PUBLIC_URL: "phd.example.com" }), null]) {
    const r = await deploy(["status"], { state: state(service, { reportedUrl: url() }) });
    assert.equal(r.code, service ? 0 : 1, r.err);
    assert.match(r.curl, new RegExp(`${STABLE}/api/health`));
    assert.equal(called(r, "run services update").length, 0);
  }
});
