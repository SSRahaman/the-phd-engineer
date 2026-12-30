import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { NUMBER, OWN_BUCKET, called, deploy, nothingWritten, published, root, settingsOf, wrap, type State } from "./secDeploy2Harness";

/*
  Running deploy/deploy.sh again keeps what the dashboard has (#card1998).

  >>> WHY: Settings → Cloud sends people to this command and says that it is safe to repeat. A run without --database pointed the
  dashboard at the empty (default) database, and the next clean-up found every picture in the bucket unused. A run without --url
  put the run.app address in place of the person's own domain. Neither said a word.
*/

/** A service as `gcloud run services describe --format=json` shows it. A value of null is read from a secret. */
const running = (env: Record<string, string | null>, size?: { memory: string; requests: number; min?: string; max?: string; cpu?: string }) => ({
  spec: { template: {
    metadata: { annotations: { ...(size?.min && { "autoscaling.knative.dev/minScale": size.min }), ...(size?.max && { "autoscaling.knative.dev/maxScale": size.max }) } },
    spec: {
      ...(size && { containerConcurrency: size.requests }),
      containers: [{
        env: Object.entries(env).map(([name, value]) => (value === null ? { name, valueFrom: { secretKeyRef: { name: `s-${name}`, key: "latest" } } } : { name, value })),
        ...(size && { resources: { limits: { cpu: size.cpu ?? "1", memory: size.memory } } }),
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
const size = (s: ReturnType<typeof settingsOf>) => ["--memory", "--cpu", "--concurrency", "--min-instances", "--max-instances"].map((f) => s.value(f));

test("a run that names nothing keeps the database, the prefix, the address and the size", async () => {
  const service = running({ ...SET, ...PLACE }, { memory: "8Gi", cpu: "2", requests: 12, min: "1", max: "7" });
  const [configure, release, shown] = await Promise.all([deploy(["configure"], { state: state(service) }), deploy(["release"], { state: state(service) }), deploy([], { state: state(service) })]);
  for (const [r, words] of [[configure, "run services update"], [release, "run deploy"]] as const) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r, words);
    for (const [name, value] of Object.entries(PLACE)) assert.equal(has(s.env, name), value);
    assert.equal(s.removeEnv, undefined);
    assert.equal(s.removeSecrets, undefined);
    assert.deepEqual(size(s), ["8Gi", "2", "12", "1", "7"], "Cloud Run takes 8Gi only with two CPUs");
    assert.doesNotMatch(r.err, /moves from/);
    // The database that is kept is the one whose rules were read.
    assert.deepEqual(r.seen.map((q) => q.url.split("/releases/")[1]), ["cloud.firestore/team-db"]);
    assert.equal(called(r, "run services describe").length, 1, "one answer for every question about what it has");
  }
  // Said before the question, too.
  assert.match(shown.out, /Service {6}phd-engineer {2}→ {2}https:\/\/phd\.example\.com\n/);
  assert.match(shown.out, /Database {5}Firestore "team-db" .*start with "acme_"/);
  assert.match(shown.out, /Scale {8}1 to 7 instances, 8Gi and 2 CPU each, at most 12 requests at a time on each/);
  nothingWritten(shown);
});

test("what a run names wins, and with --data-copied the data moves as well", async () => {
  const service = running({ ...SET, ...PLACE }, { memory: "4Gi", requests: 12, min: "1", max: "7" });
  const env = { PHD_FIRESTORE_DATABASE: "other", PHD_FIRESTORE_PREFIX: "beta", PHD_PUBLIC_URL: `${url()}/`, PHD_MEMORY: "2Gi", PHD_CONCURRENCY: "20", PHD_MIN_INSTANCES: "0", PHD_MAX_INSTANCES: "2" };
  const [flags, shell, back, shown, prepared] = await Promise.all([
    deploy(["configure", "--database", "other", "--data-copied", "--url", `${url()}/`, "--memory", "2Gi", "--concurrency", "20", "--min-instances", "0", "--max-instances", "2"], { state: state(service) }),
    deploy(["configure", "--data-copied"], { state: state(service), env }),
    deploy(["configure", "--database", "(default)", "--data-copied"], { state: state(service) }),
    deploy(["--database", "other", "--data-copied"], { state: state(service) }),
    deploy(["provision", "--database", "other"], { state: state(service) }),
  ]);
  for (const [r, prefix] of [[flags, "acme"], [shell, "beta"]] as const) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r);
    assert.deepEqual([has(s.env, "PHD_FIRESTORE_DATABASE"), has(s.env, "PHD_FIRESTORE_PREFIX"), has(s.env, "PHD_PUBLIC_URL")], ["other", prefix, url()]);
    assert.deepEqual(size(s), ["2Gi", "1", "20", "0", "2"]);
    assert.ok(r.err.includes(`! the service moves from database "team-db" (collections "acme_…") to database "other" (collections "${prefix}_…") (--data-copied): what was not copied there will show as missing, and the daily clean-up deletes its files\n`), r.err);
  }
  assert.equal(back.code, 0, back.err);
  assert.equal(settingsOf(back).removeEnv, "PHD_FIRESTORE_DATABASE");
  assert.equal(has(settingsOf(back).env, "PHD_FIRESTORE_DATABASE"), undefined);
  assert.match(back.err, /the service moves from database "team-db" \(collections "acme_…"\) to database "\(default\)" /);
  assert.equal(shown.err.match(/moves from database/g)?.length, 1);
  nothingWritten(shown);
  // This step makes the database that the data is then copied to, and leaves the service where it is: it still reads the old one.
  assert.equal(prepared.code, 0, prepared.err);
  assert.equal(prepared.err, "");
  const grants = prepared.calls.filter((c) => c.includes("add-iam-policy-binding") && c.includes("--role=roles/datastore.user")).map((c) => /databases\/([^"]+)"/.exec(c.join(" "))![1]);
  assert.deepEqual(grants, ["other", "team-db"], "also for a service that has only the project-wide grant, which this step takes away");
});

test("without --data-copied no step leaves the data behind, because the clean-up would delete its files", async () => {
  const service = running({ ...SET, ...PLACE });
  const steps = [[], ["release"], ["configure"], ["finish"]];
  for (const r of await Promise.all(steps.map((step) => deploy([...step, "--yes", "--database", "other"], { state: state(service) })))) {
    assert.equal(r.code, 1, r.calls[0]?.join(" "));
    assert.ok(r.err.includes('Stopped: The running service keeps its data in database "team-db" (collections "acme_…"). This run would point it at database "other" (collections "acme_…"), where that data is not: people would find an empty dashboard, and the daily clean-up would delete the files that belong to the old data, for good. Nothing was changed.'), r.err);
    assert.match(r.err, /copy the data first \(deploy\/README\.md, "Moving to another database"\), then run again with --data-copied\./);
    nothingWritten(r);
  }
  const [back, prefix, both, same] = await Promise.all([
    deploy(["configure", "--database", "(default)"], { state: state(service) }),
    deploy(["configure"], { state: state(service), env: { PHD_FIRESTORE_PREFIX: "beta" } }),
    // The files get a place of their own too, so the clean-up is no danger to the old ones.
    deploy(["configure", "--database", "other", "--bucket", "new-files", "--files-copied"], { state: state(service) }),
    deploy(["configure", "--database", "team-db"], { state: state(service), env: { PHD_FIRESTORE_PREFIX: "acme" } }),
  ]);
  for (const r of [back, prefix, both]) { assert.equal(r.code, 1); nothingWritten(r); }
  assert.match(prefix.err, /in database "team-db" \(collections "acme_…"\)\. This run would point it at database "team-db" \(collections "beta_…"\)/);
  assert.match(both.err, /people would find an empty dashboard\. Nothing was changed\./);
  // Set up by hand: the database is named, the mode and the prefix are not. An update is no move.
  const byHand = await deploy(["configure"], { state: state(running({ PHD_GCS_BUCKET: "b", PHD_FIRESTORE_DATABASE: "team-db" })) });
  assert.equal(byHand.code, 0, byHand.err);
  assert.doesNotMatch(byHand.err, /keeps its data|moves from/);
  assert.equal(same.code, 0, same.err);
  // The heading that the sentence names is there.
  assert.match(readFileSync(path.join(root, "deploy/README.md"), "utf8"), /^#+ Moving to another database$/m);
});

test("a region that is left out is the one where the dashboard runs, also when gcloud is set to another one", async () => {
  const at = (r: Awaited<ReturnType<typeof deploy>>) => { const c = called(r, "run services update")[0]; return c?.[c.indexOf("--region") + 1]; };
  const run = (regions: string[], gcloudRegion?: string) => deploy(["configure", "--region", ""], { state: state(running({ ...SET, ...PLACE }), { regions, gcloudRegion }) });
  const [one, elsewhere, same, none, fresh, picked] = await Promise.all([
    run(["asia-south1"]), run(["asia-south1"], "europe-west1"), run(["asia-south1"], "asia-south1"), run([]), run([], "europe-west1"), run(["asia-south1", "us-central1"], "us-central1"),
  ]);
  assert.deepEqual([one, elsewhere, same, none, fresh, picked].map(at), ["asia-south1", "asia-south1", "asia-south1", "us-central1", "europe-west1", "us-central1"]);
  assert.match(elsewhere.out, /phd-engineer runs in asia-south1, so this run is about that one\. gcloud on this computer is set to europe-west1; to use that region, add --region europe-west1\./);
  for (const r of [one, same, none, fresh, picked]) assert.doesNotMatch(r.out, /this run is about that one/);
  // The whole name counts: `=` of gcloud's filters will match a word of a longer name one day, and says so.
  assert.ok(called(one, "run services list")[0].includes("--filter=metadata.name~^phd-engineer$"));
  for (const two of [await run(["asia-south1", "us-central1"]), await run(["asia-south1", "us-central1"], "europe-west1")]) {
    assert.equal(two.code, 1);
    assert.match(two.err, /Stopped: phd-engineer runs in more than one region: asia-south1, us-central1\. Say which one this run is for: --region\./);
    nothingWritten(two);
  }
});

test("the key of the stored Git credentials is the one that the service reads now", async () => {
  // Made at a second address, or by hand: the secret does not have the service's name.
  const service = running({ ...SET, ...PLACE, PHD_SECRET: null }), secrets = ["s-PHD_SECRET", "phd-engineer-setup-code", "phd-engineer-cron-secret"];
  const [configure, provision] = await Promise.all([deploy(["configure"], { state: state(service, { secrets }) }), deploy(["provision"], { state: state(service, { secrets }) })]);
  assert.equal(configure.code, 0, configure.err);
  assert.match(settingsOf(configure).secrets, /^PHD_SECRET=s-PHD_SECRET:latest,/);
  assert.equal(provision.code, 0, provision.err);
  assert.equal(called(provision, "secrets create").length, 0);
  // gcloud keeps an alias for a secret of another project. The service goes on reading that one, and none is made here (#card2010).
  const alias = structuredClone(service) as { spec: { template: { metadata: { annotations: Record<string, string> } } } };
  alias.spec.template.metadata.annotations["run.googleapis.com/secrets"] = "s-PHD_SECRET:projects/1/secrets/key";
  const [kept, made] = await Promise.all([deploy(["configure"], { state: state(alias) }), deploy(["provision"], { state: state(alias, { secrets: secrets.slice(1) }) })]);
  assert.equal(kept.code, 0, kept.err);
  assert.doesNotMatch(settingsOf(kept).secrets, /PHD_SECRET=/);
  assert.equal(made.code, 0, made.err);
  assert.equal(called(made, "secrets create").length, 0);
});

test("open rules under a running dashboard are to be closed: another database would leave its data behind", async () => {
  const open = published(wrap("allow read: if true;"), "cloud.firestore/team-db");
  const r = await deploy(["release"], { state: state(running({ ...SET, ...PLACE })), rules: open });
  assert.equal(r.code, 1);
  assert.match(r.err, /Two ways forward:\n {4}1\. When no web or mobile app uses this database, publish rules that let nobody in \(allow read, write: if false;\) in the Firebase console, under Databases & Storage, Firestore, Rules, and run again\.\n {4}2\. Once you have checked .* --accept-existing-rules\./);
  assert.doesNotMatch(r.err, /--database/);
  nothingWritten(r);
  const unread = await deploy(["release"], { state: state(running({ ...SET, ...PLACE }), { token: "" }) });
  assert.match(unread.err, /gcloud gave no access token.*\n.*\n {2}Two ways forward:\n {4}1\. Run again once the rules can be read\. The reason is above\.\n/);
});

test("a new service, and one that the Cloud Run button has just made, get the defaults", async () => {
  const [fresh, button, older] = await Promise.all([
    deploy(["configure"], { state: state(null) }),
    // The button's own numbers, and none of this script's settings yet.
    deploy(["configure"], { state: state(running({}, { memory: "2Gi", requests: 80, max: "100" })) }),
    // Set up by this script, on (default), with the numbers it always gave.
    deploy(["configure"], { state: state(running({ ...SET, PHD_FIRESTORE_PREFIX: "phd", PHD_PUBLIC_URL: STABLE }, { memory: "1Gi", requests: 40, max: "3", cpu: "1000m" })) }),
  ]);
  for (const r of [fresh, button, older]) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r);
    assert.deepEqual([has(s.env, "PHD_FIRESTORE_PREFIX"), has(s.env, "PHD_PUBLIC_URL"), s.removeEnv], ["phd", STABLE, "PHD_FIRESTORE_DATABASE"]);
    assert.deepEqual(size(s), ["1Gi", "1", "40", "0", "3"]);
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
  // `status` changes nothing, so it asks the address that it is given.
  const asked = await deploy(["status", "--url", url()], { state: state(null, { serviceError: denied }) });
  assert.equal(asked.code, 0, asked.err);
  assert.match(asked.out, /✓ Database: answers/);
});

test("a setting that is read from a secret is not guessed, and half an address is not written again", async () => {
  for (const name of Object.keys(PLACE)) {
    const r = await deploy(["configure"], { state: state(running({ ...SET, ...PLACE, [name]: null })) });
    assert.equal(r.code, 1, name);
    assert.ok(r.err.includes(`The running service reads ${name} from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed.`), r.err);
    nothingWritten(r);
  }
  // Going back to (default) only takes the setting off, which works for one from a secret too.
  const back = await deploy(["configure", "--database", "(default)", "--data-copied"], { state: state(running({ ...SET, ...PLACE, PHD_FIRESTORE_DATABASE: null })) });
  assert.equal(back.code, 0, back.err);
  assert.equal(settingsOf(back).removeSecrets, "PHD_FIRESTORE_DATABASE");
  assert.match(back.err, /moves from a database whose name is read from a secret \(collections "acme_…"\) to database "\(default\)"/);
  for (const half of ["phd.example.com", "https://phd.example.com/app", "https://phd.example.com@@PHD_MODE=local"]) {
    const service = running({ ...SET, ...PLACE, PHD_PUBLIC_URL: half }), r = await deploy(["configure"], { state: state(service) });
    assert.equal(r.code, 1, half);
    assert.ok(r.err.includes(`Stopped: The running service names "${half}" as the address people use (PHD_PUBLIC_URL)`), r.err);
    assert.ok(r.err.includes(`Say the right one: --url https://phd.example.com, or --url ${STABLE} for the one that Cloud Run gave it.`), r.err);
    nothingWritten(r);
    const said = await deploy(["configure", "--url", url()], { state: state(service) });
    assert.equal(has(settingsOf(said).env, "PHD_PUBLIC_URL"), url());
  }
});

// ── an address that does not answer ──────────────────────────────────────────────────────────

let server: Server;
const url = () => { const a = server.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };
before(async () => {
  server = createServer((req, res) => { res.end(req.url?.startsWith("/api/cron/setup") ? JSON.stringify({ ok: true, checks: [{ state: "ok", label: "Database", detail: "answers" }] }) : '{"ok":true}'); });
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

test("a new address that does not answer yet is not used: the dashboard keeps the one it has", async () => {
  const had = running({ ...SET, ...PLACE, PHD_PUBLIC_URL: url() });
  const r = await deploy(["finish", "--url", SILENT], { state: state(had, { reportedUrl: "http://127.0.0.1:10" }) });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes(`The dashboard does not answer at ${SILENT}, so its address is ${url()} for now.`), r.err);
  // It was written first and taken back later. A run that broke off in between left people with it (#card2010).
  assert.deepEqual(called(r, "run services update").map((c) => has(c[c.indexOf("--update-env-vars") + 1], "PHD_PUBLIC_URL")), [url()]);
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
  // Somebody looked at the rules by hand. Without the flag the next update stops there again (#card2010).
  for (const [args, line] of [
    [[], "us-central1 --yes"], [["--service", "second"], "us-central1 --service second --yes"], [["--accept-existing-rules"], "us-central1 --accept-existing-rules --yes"],
  ] as const) {
    const r = await deploy(["finish", "--url", url(), ...args], { state: state(null, { secrets: ["second-secret", "second-setup-code", "second-cron-secret", "phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"] }) });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(`Update later:  git pull && ./deploy/deploy.sh --project ${r.project} --region ${line}\n`), r.out);
    // Nobody reads the rules for them any more.
    const look = 'So look at them first: none may match collections starting with "phd_".';
    assert.equal(r.out.includes(`This command does not check the Firebase security rules. ${look}\n`), line.includes("--accept"), r.out);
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
