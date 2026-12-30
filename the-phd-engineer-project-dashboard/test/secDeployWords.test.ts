import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { NUMBER, OWN_BUCKET, called, deploy, nothingWritten, root, settingsOf, type Run, type State } from "./secDeploy2Harness";

/*
  What deploy/deploy.sh does about the address, the other dashboards of the project, the bucket step and the daily job, and that its
  screen says what it does (#card2010).

  >>> WHY: people act on these sentences. "It gets files of its own" stood above a bucket that another dashboard used. "To use another
  address, run this again" named a command that changes nothing. So where the script prints a command, the test takes it from the screen
  and follows it.
*/

type Env = Record<string, string | null | { secret: string }>;
type Notes = { service?: Record<string, string>; version?: Record<string, string> };
/** A dashboard as gcloud shows it. A value of null is read from the secret "s". `notes`: its annotations, on the service and on its version. */
const dashboard = (name: string, region: string, env: Env, notes: Notes = {}) => ({
  metadata: { name, labels: { "cloud.googleapis.com/location": region }, annotations: notes.service ?? {} },
  spec: { template: { metadata: { annotations: notes.version ?? {} }, spec: { containers: [{ env: Object.entries<Env[string]>({ PHD_MODE: "hosted", ...env }).map(([n, value]) => (typeof value === "string" ? { name: n, value } : { name: n, valueFrom: { secretKeyRef: { name: value?.secret ?? "s", key: "latest" } } })) }] } } },
});
const STABLE = `https://phd-engineer-${NUMBER}.us-central1.run.app`;
/** The dashboard that runs, as this script set it up. */
const mine = (project: string, env: Env = {}, notes?: Notes) =>
  dashboard("phd-engineer", "us-central1", { PHD_OBJECTS_BACKEND: "gcs", PHD_GCS_BUCKET: `${project}-phd-files`, PHD_FIRESTORE_PREFIX: "phd", PHD_PUBLIC_URL: STABLE, ...env }, notes);

type One = { args: string[]; state?: Partial<State>; env?: Record<string, string> };
let runs = 0;
/** One run. Its project is called `acme-N`, and the usual bucket has that name in it. The databases and the bucket are there. */
const run = async (one: (project: string) => One): Promise<Run> => {
  const project = `acme-${++runs}`, { args, state, env } = one(project);
  const r = await deploy(args, { env, state: { databases: { "(default)": "FIRESTORE_NATIVE", other: "FIRESTORE_NATIVE", second: "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET, ...state } });
  assert.equal(r.project, project);
  return r;
};
const has = (env: string, name: string) => env.replace(/^\^@@\^/, "").split("@@").find((e) => e.startsWith(`${name}=`))?.slice(name.length + 1);
/** Every address that a run wrote on the service, in order. */
const addresses = (r: Run) => r.calls.filter((c) => c.includes("run") && (c.includes("deploy") || c.includes("update"))).map((c) => has(c[c.indexOf("--update-env-vars") + 1], "PHD_PUBLIC_URL"));
/** The arguments of a printed command, as a shell reads them. */
const words = (command: string) => execFileSync("bash", ["-c", `printf '%s\\0' ${command}`], { encoding: "utf8" }).split("\0").slice(0, -1);
/** The options of a printed deploy command, without the project and the region: each run here has them already. */
const options = (command: string) => words(command).slice(words(command).indexOf("--region") + 2);
/** The commands that stand on a line of their own. */
const commands = (text: string) => text.split("\n").filter((l) => /^ {6}\S/.test(l)).map((l) => l.trim());

// ── dashboards on this computer, each at an address of its own ───────────────────────────────

const servers: Server[] = [];
/** What a site answers to a path: the status, the text and what else is in the head. */
type Site = (path: string) => readonly [status: number, body: string, head?: Record<string, string>];
const OK = '{"ok":true}', isCheck = (p: string) => p.startsWith("/api/cron/setup");
const HEALTHY: Site = (p) => [200, isCheck(p) ? JSON.stringify({ ok: true, checks: [{ state: "ok", label: "Database", detail: "answers" }] }) : OK];
/** `up` says whether question number n to /api/health gets an answer. */
const serve = async (up: (n: number) => boolean = () => true, site = HEALTHY) => {
  let n = 0;
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const [status, body, head] = site(req.url ?? "");
    res.writeHead(req.url === "/api/health" && !up(++n) ? 503 : status, head); res.end(body);
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const a = server.address();
  return { url: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`, asked };
};
let home: Awaited<ReturnType<typeof serve>>;
before(async () => { home = await serve(); });
after(() => { for (const s of servers) s.close(); });
const SILENT = "http://127.0.0.1:9";      // nobody listens there
const at = (url: string) => (p: string) => mine(p, { PHD_PUBLIC_URL: url });

// ── the address ──────────────────────────────────────────────────────────────────────────────

test("no run writes an address that has not answered, so one that breaks off leaves the dashboard where people reach it", async () => {
  for (const step of ["configure", "finish", "--yes"]) {
    const r = await run((p) => ({ args: [step, "--url", SILENT], state: { service: at(home.url)(p) } }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(addresses(r), [home.url], step);
    assert.ok(r.err.includes(`! The dashboard does not answer at ${SILENT}, so its address is ${home.url} for now. This run asks once more at the end.\n`), r.err);
    // The last words on the screen: where the dashboard is, and how to go on.
    assert.ok(r.err.endsWith(`! The dashboard is at ${home.url}, not at ${SILENT} yet. When ${SILENT}/api/health shows "ok":true in your browser, run this:\n      ./deploy/deploy.sh --project ${r.project} --region us-central1 --url ${SILENT}\n`), r.err);
  }
  // A new dashboard has no address that could be asked before. It starts at the one that Cloud Run gives it.
  const fresh = await run(() => ({ args: ["release", "--service", "second", "--url", SILENT] }));
  assert.equal(fresh.code, 0, fresh.err);
  assert.deepEqual(addresses(fresh), [`https://second-${NUMBER}.us-central1.run.app`]);
  assert.ok(fresh.out.includes(`A new dashboard starts at https://second-${NUMBER}.us-central1.run.app. When it runs, this script asks ${SILENT} and makes that its address if it answers.\n`), fresh.out);
  assert.deepEqual(commands(fresh.err), [`./deploy/deploy.sh --project ${fresh.project} --region us-central1 --service second --url ${SILENT}`]);
});

test("an address that answers is used: from the release on, and by a new dashboard as soon as that one runs", async () => {
  const domain = await serve();
  const known = await run((p) => ({ args: ["finish", "--url", domain.url], state: { service: at(home.url)(p) } }));
  assert.equal(known.code, 0, known.err);
  assert.deepEqual(addresses(known), [domain.url]);
  assert.equal(known.err, "");
  // The Cloud Run button has made the service, and nothing is set yet. Here the address that Cloud Run gave it answers.
  const button = { ...dashboard("phd-engineer", "us-central1", {}, { service: { "run.googleapis.com/urls": JSON.stringify([home.url]) } }), spec: { template: { spec: { containers: [{}] } } } };
  const late = await serve((n) => n > 3);
  const made = await run(() => ({ args: ["finish", "--url", late.url], state: { service: button } }));
  assert.equal(made.code, 0, made.err);
  assert.deepEqual(addresses(made), [home.url, late.url]);
  const fresh = await run(() => ({ args: ["--yes", "--url", domain.url] }));
  assert.equal(fresh.code, 0, fresh.err);
  assert.deepEqual(addresses(fresh), [STABLE, domain.url]);
  for (const [r, url] of [[known, domain.url], [made, late.url], [fresh, domain.url]] as const) {
    assert.ok(r.out.includes(`Open           ${url}\n`), r.out);
    assert.deepEqual(called(r, "scheduler jobs create").map((c) => c[c.indexOf("--uri") + 1]), [`${url}/api/cron/housekeeping`]);
    assert.deepEqual(commands(r.err), [], "nothing is left to do");
  }
});

test("an address that begins to answer during the run is the dashboard's at the end of it", async () => {
  for (const step of ["configure", "finish"]) {
    const late = await serve((n) => n > 3);
    const r = await run((p) => ({ args: [step, "--url", late.url], state: { service: at(home.url)(p) } }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(addresses(r), [home.url, late.url]);
    assert.ok(r.out.includes(`✓ ${late.url} answers, and the service has it as its address now\n`), r.out);
    assert.doesNotMatch(r.err, /not at/);
    // gcloud refuses it: the dashboard stays where it is, and the run says so.
    const no = await serve((n) => n > 3);
    const refused = await run((p) => ({ args: [step, "--url", no.url], state: { service: at(home.url)(p), addressRefused: true } }));
    assert.equal(refused.code, 0, refused.err);
    assert.ok(refused.err.includes(`! ${no.url} answers, but it could not be written on the service (gcloud's reason is above). The service has ${home.url} as its address.\n`), refused.err);
    assert.deepEqual(commands(refused.err), [`./deploy/deploy.sh --project ${refused.project} --region us-central1 --url ${no.url}`]);
  }
});

test("an address that is silent again after the release is taken back, and a refusal is no 'Done'", async () => {
  const once = () => serve((n) => n === 1), [back, stuck] = [await once(), await once()];
  const r = await run((p) => ({ args: ["finish", "--url", back.url], state: { service: at(home.url)(p) } }));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(addresses(r), [back.url, home.url]);
  assert.ok(r.err.includes(`! ${back.url} does not answer; using ${home.url}.\n`), r.err);
  assert.deepEqual(commands(r.err), [`./deploy/deploy.sh --project ${r.project} --region us-central1 --url ${back.url}`]);
  const refused = await run((p) => ({ args: ["finish", "--url", stuck.url], state: { service: at(home.url)(p), addressRefused: true } }));
  assert.equal(refused.code, 1);
  assert.match(refused.err, /\(gcloud\.run\.services\.update\) PERMISSION_DENIED/);
  assert.ok(refused.err.includes(`Stopped: The service has ${stuck.url} as its address, and ${stuck.url} does not answer. ${home.url} could not be written in its place (gcloud's reason is above). The dashboard itself runs: ${home.url} answers. Run this again with --url ${home.url}.\n`), refused.err);
  assert.doesNotMatch(refused.err + refused.out, /using |Done/);
});

test("in a project without the stable address the next run puts right what a broken-off first run left", async () => {
  const real = "https://phd-engineer-abc123-uc.a.run.app", urls = (...list: string[]) => ({ service: { "run.googleapis.com/urls": JSON.stringify(list) } });
  for (const [notes, own, wanted] of [
    [urls(real), STABLE, real],
    // Both are its own, or gcloud does not say: the address stays. So does one that somebody chose.
    [urls(STABLE, real), STABLE, STABLE], [urls(STABLE, real), real, real], [{}, STABLE, STABLE], [urls(real), "https://phd.example.com", "https://phd.example.com"],
  ] as const) {
    const r = await run((p) => ({ args: ["configure"], state: { service: mine(p, { PHD_PUBLIC_URL: own }, notes) } }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(addresses(r), [wanted]);
    assert.equal(r.err, "");
  }
});

test("what `status` says about a silent address can be done, and it does not take minutes to say it", async () => {
  let command = "";
  for (const args of [[], ["--service", "second"]]) {
    const r = await run((p) => ({ args: ["status", ...args], state: { service: at(SILENT)(p), reportedUrl: home.url } }));
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes(`· ${SILENT} does not answer yet. This run goes on asking, for some minutes at most.\n`), r.out);
    assert.ok(r.curl.split(`${SILENT}/api/health`).length - 1 <= 5, "another address answers, so the dashboard runs and waiting does not help");
    command = /To use another address, run this: (.*)\n/.exec(r.err)?.[1] ?? "";
    assert.equal(command, `./deploy/deploy.sh --project ${r.project} --region us-central1${args.map((a) => ` ${a}`).join("")} --url https://…`, r.err);
  }
  const done = await run((p) => ({ args: ["--yes", ...options(command.replace("https://…", home.url))], state: { service: at(SILENT)(p), secrets: ["second-secret", "second-setup-code", "second-cron-secret"] } }));
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(addresses(done), [home.url]);
});

test("another website is no answer and never gets the secret, and another dashboard is named, with the command that leads back", async () => {
  const parked = await serve(undefined, () => [200, "<html><title>This domain is parked</title></html>"]);
  const elsewhere = await serve(undefined, () => [302, "", { location: `${home.url}/` }]);
  for (const site of [parked, elsewhere]) for (const step of ["finish", "--yes"]) {
    const r = await run((p) => ({ args: [step, "--url", site.url], state: { service: at(home.url)(p) } }));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(addresses(r), [home.url], step);
    assert.ok(r.err.includes(`! The dashboard does not answer at ${site.url}, so its address is ${home.url} for now.`), r.err);
    assert.deepEqual([...new Set(site.asked)], ["GET /api/health"], "only the question that carries no secret");
  }
  // For example the one on the server that somebody is leaving. It says "ok" too, so the check at the end finds it out.
  const other = await serve(undefined, (p) => (isCheck(p) ? [401, '{"error":"unauthorized"}'] : [200, OK]));
  for (const [args, name] of [[[], "phd-engineer"], [["--service", "second"], "second"]] as const) {
    const r = await run((p) => ({ args: ["--yes", ...args, "--url", other.url], state: { service: at(home.url)(p), secrets: ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret", "second-secret", "second-setup-code", "second-cron-secret"] } }));
    assert.equal(r.code, 1, r.out);
    const back = `./deploy/deploy.sh --project ${r.project} --region us-central1${args.map((a) => ` ${a}`).join("")} --url ${STABLE.replace("phd-engineer", name)}`;
    assert.ok(r.err.endsWith(`Stopped: ${other.url} answers, but it refused the secret of ${name}, so it looks like another dashboard. People who are not signed in are sent to that address. To give ${name} its own one back, run this: ${back}\n`), r.err);
  }
});

// ── the other dashboards of the project ──────────────────────────────────────────────────────

const STEPS = [[], ["provision"], ["release"], ["configure"], ["finish"]];
const TEAM = (env: Env) => dashboard("team-dash", "us-central1", { PHD_GCS_BUCKET: "team-files", PHD_FIRESTORE_DATABASE: "team-dash", ...env });

test("a neighbour's name that is read from a secret is never taken for another place", async () => {
  const DELETE = "with the same files and different databases they delete each other's pictures and skill files, every day and for good";
  const MISS = "with the same data and different places for files they miss each other's pictures and uploads";
  for (const [env, names, places, harm, own] of [
    [{ PHD_GCS_BUCKET: null }, "PHD_GCS_BUCKET", "FILES", DELETE, "a bucket that is not there yet: --bucket NAME"],
    [{ PHD_GCS_BUCKET: null, PHD_OBJECTS_BACKEND: null }, "PHD_OBJECTS_BACKEND and PHD_GCS_BUCKET", "FILES", DELETE, "a bucket that is not there yet: --bucket NAME"],
    [{ PHD_FIRESTORE_DATABASE: null }, "PHD_FIRESTORE_DATABASE", "DATA", MISS, "a database that is not there yet: --database NAME"],
    [{ PHD_FIRESTORE_DATABASE: "(default)", PHD_FIRESTORE_PREFIX: null }, "PHD_FIRESTORE_PREFIX", "DATA", MISS, "a database that is not there yet: --database NAME"],
    [{ PHD_GCS_BUCKET: null, PHD_FIRESTORE_DATABASE: null }, "PHD_GCS_BUCKET and PHD_FIRESTORE_DATABASE", "FILES and DATA", DELETE, "a bucket that is not there yet: --bucket NAME, and a database that is not there yet: --database NAME"],
  ] as const) {
    // Every step asks the same guard, so one of these goes through them all.
    for (const step of names === "PHD_GCS_BUCKET" ? STEPS : [["configure"]]) {
      const r = await run(() => ({ args: [...step, "--yes"], state: { others: [TEAM(env)] } }));
      assert.equal(r.code, 1, `${names} ${step[0]}`);
      const as = names.includes(" and ") ? "plain variables with the same values" : "a plain variable with the same value";
      assert.ok(r.err.includes(`Stopped: The dashboard team-dash (us-central1) reads ${names} from a secret, so this script cannot see whether it uses ${places.replace("FILES", `gs://${r.project}-phd-files`).replace("DATA", 'database "(default)" (collections "phd_…")')} too. Two dashboards share their database and their files, or neither: ${harm}. Nothing was changed.\n  Open the service team-dash (us-central1) in the Cloud Run console, make ${names} ${as}, then run this again.\n  For a dashboard of its own, run this again with ${own}.\n`), r.err);
      nothingWritten(r);
    }
  }
  // The way out: a bucket and a database that this run makes are nobody else's.
  const own = await run(() => ({ args: ["provision", "--bucket", "new-files", "--database", "new-data"], state: { bucket: null, others: [TEAM({ PHD_GCS_BUCKET: null, PHD_FIRESTORE_DATABASE: null })] } }));
  assert.equal(own.code, 0, own.err);
  assert.deepEqual([called(own, "storage buckets create").length, called(own, "firestore databases create").length], [1, 1]);
});

test("a dashboard with its own name on its places goes on beside such a neighbour, and an update says only what is sure", async () => {
  const second = await run((p) => ({ args: ["configure", "--service", "second"], state: { others: [mine(p, { PHD_GCS_BUCKET: null, PHD_FIRESTORE_DATABASE: null })] } }));
  assert.equal(second.code, 0, second.err);
  const { env } = settingsOf(second);
  assert.deepEqual([has(env, "PHD_FIRESTORE_DATABASE"), has(env, "PHD_GCS_BUCKET")], ["second", `${second.project}-second-files`]);
  // The places of a dashboard that runs were chosen before. What cannot be seen is no news then.
  const update = await run((p) => ({ args: ["configure"], state: { service: mine(p), others: [TEAM({ PHD_GCS_BUCKET: null, PHD_FIRESTORE_DATABASE: null })] } }));
  assert.equal(update.code, 0, update.err);
  for (const r of [second, update]) assert.equal(r.err, "");
  // One place is certainly the same, and the other may be.
  const half = await run((p) => ({ args: ["configure"], state: { service: mine(p), others: [TEAM({ PHD_GCS_BUCKET: `${p}-phd-files`, PHD_FIRESTORE_DATABASE: null })] } }));
  assert.equal(half.code, 0, half.err);
  assert.match(half.err, /! The dashboard team-dash \(us-central1\) reads PHD_FIRESTORE_DATABASE from a secret, so this script cannot see whether it uses database "\(default\)" \(collections "phd_…"\) too\. .* make PHD_FIRESTORE_DATABASE a plain variable with the same value, then run this again\.\n$/);
  // A move into a place that is there may meet it.
  const move = await run((p) => ({ args: ["configure", "--database", "other", "--data-copied"], state: { service: mine(p), others: [TEAM({ PHD_FIRESTORE_DATABASE: null })] } }));
  assert.equal(move.code, 1);
  assert.doesNotMatch(move.err, /For a dashboard of its own/, "it is none");
  nothingWritten(move);
});

test("the flags for a second address lead there, or the run says why there are none", async () => {
  const S3 = { PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "team-files", PHD_S3_ENDPOINT: "https://s3.example.com", PHD_S3_REGION: "eu-1", PHD_S3_ADDRESSING: "virtual" };
  const secrets = ["secret", "setup-code", "cron-secret", "s3-access-key-id", "s3-secret-access-key"].map((s) => `phd-engineer-${s}`);
  const there = (env: Env) => [dashboard("phd-engineer", "asia-south1", { PHD_GCS_BUCKET: "team-files", ...env })];
  const asked = await run(() => ({ args: ["configure"], state: { others: there(S3), secrets } }));
  const flags = /run this again with (--database .*)\.\n/.exec(asked.err)?.[1];
  assert.equal(flags, '--database "(default)" --objects s3 --s3-bucket team-files --s3-endpoint https://s3.example.com --s3-region eu-1 --s3-addressing virtual', asked.err);
  const opened = await run(() => ({ args: ["configure", ...words(flags!)], state: { others: there(S3), secrets } }));
  assert.equal(opened.code, 0, opened.err);
  for (const [name, value] of Object.entries(S3)) assert.equal(has(settingsOf(opened).env, name), value);

  const NO = "This script cannot open the same dashboard at a second address";
  const folder = `${NO}: its files are in a folder inside the bucket, and no option names a folder. The service that runs can get another address without a second one: deploy/README.md, "Your own domain".\n`;
  const secret = (names: string, as: string) => `${NO} yet, because it reads ${names} from a secret. Open the service phd-engineer (asia-south1) in the Cloud Run console, make ${names} ${as}, then run this again.\n`;
  for (const [env, reason] of [
    [{ PHD_GCS_PREFIX: "/team/" }, folder], [{ PHD_GCS_PREFIX: null }, folder], [{ ...S3, PHD_S3_PREFIX: "team" }, folder],
    [{ PHD_GCS_BUCKET: null }, secret("PHD_GCS_BUCKET", "a plain variable with the same value")],
    [{ PHD_FIRESTORE_DATABASE: null, PHD_FIRESTORE_PREFIX: null }, secret("PHD_FIRESTORE_DATABASE and PHD_FIRESTORE_PREFIX", "plain variables with the same values")],
    [{ ...S3, PHD_S3_ADDRESSING: null }, secret("PHD_S3_ADDRESSING", "a plain variable with the same value")],
  ] as const) {
    const region = await run(() => ({ args: ["configure"], state: { others: there(env), secrets } }));
    assert.equal(region.code, 1);
    assert.ok(region.err.endsWith(`\n  To update the one that runs, run this again with --region asia-south1.\n  ${reason}`), region.err);
  }
  // The same words where a second dashboard is refused: the files are in the folder of the first one, and this run cannot go there.
  const beside = await run(() => ({ args: ["configure", "--service", "second", "--database", "(default)"], state: { others: there({ PHD_GCS_PREFIX: "team" }) } }));
  assert.ok(beside.err.endsWith(`with another database: --database NAME.\n  ${folder}`), beside.err);
  assert.match(readFileSync(path.join(root, "deploy/README.md"), "utf8"), /^#+ Your own domain$/m);
});

test("a neighbour whose data is in another project is another dashboard, also when the names are the same", async () => {
  const far = (region = "us-central1") => dashboard("phd-engineer", region, { PHD_GCP_PROJECT: "acme-data", PHD_GCS_BUCKET: "team-files", PHD_FIRESTORE_DATABASE: "team" });
  const reason = "  This script cannot open the same dashboard at a second address: its data is in the project acme-data, and this script uses only databases of the project that it deploys to.\n";
  // By the names alone this was a second address. It got an empty database of this project, and its clean-up the files of the first.
  for (const step of [["provision"], ["configure"], []]) {
    const r = await run(() => ({ args: [...step, "--yes", "--service", "second", "--database", "team", "--bucket", "team-files"], state: { others: [far()] } }));
    assert.equal(r.code, 1, step[0]);
    assert.ok(r.err.includes('Stopped: The dashboard phd-engineer (us-central1) keeps its files in gs://team-files too, but its data in database "team" (collections "phd_…") of the project acme-data. '), r.err);
    assert.ok(r.err.endsWith(reason), r.err);
    nothingWritten(r);
  }
  const region = await run(() => ({ args: ["configure"], state: { others: [far("asia-south1")] } }));
  assert.ok(region.err.endsWith(`run this again with --region asia-south1.\n${reason}`), region.err);
  // An update beside one that only has the same names there says nothing.
  const update = await run((p) => ({ args: ["configure"], state: { service: mine(p), others: [TEAM({ PHD_FIRESTORE_DATABASE: "(default)", PHD_GCP_PROJECT: "acme-data" })] } }));
  assert.deepEqual([update.code, update.err], [0, ""]);
  // This project, by its id or by its number, is no other one.
  for (const named of ["id", "number"]) {
    const same = await run((p) => ({ args: ["--service", "second", "--database", "(default)", "--bucket", `${p}-phd-files`], state: { others: [mine(p, { PHD_GCP_PROJECT: named === "id" ? p : NUMBER })] } }));
    assert.match(same.out, /This is the same dashboard as phd-engineer \(us-central1\), at a second address/, same.err);
  }
});

// ── a dashboard with two addresses moves ─────────────────────────────────────────────────────

/** The other address of the dashboard `mine`: the same database and the same files. */
const twin = (p: string, env: Env = {}, name = "second", region = "us-central1") => dashboard(name, region, { PHD_GCS_BUCKET: `${p}-phd-files`, PHD_SECRET: null, ...env });

test("a dashboard with two addresses moves to another database, one address after the other", async () => {
  // Step 1 of the README only makes the database.
  const ready = await run((p) => ({ args: ["provision", "--database", "new-data"], state: { service: mine(p), others: [twin(p)] } }));
  assert.equal(ready.code, 0, ready.err);
  assert.equal(ready.err, "");
  assert.equal(called(ready, "firestore databases create").length, 1);
  for (const step of ["configure", "--yes"]) {
    const first = await run((p) => ({ args: [step, "--database", "other", "--data-copied"], state: { service: at(home.url)(p), others: [twin(p)] } }));
    assert.equal(first.code, 0, first.err);
    const command = `./deploy/deploy.sh --project ${first.project} --region us-central1 --service second --database "other" --data-copied`;
    const said = `! second (us-central1) is another address of this same dashboard, and it still uses database "(default)" (collections "phd_…"). What people save there does not come here. Its clean-up goes by the old data too: at 03:17 UTC it deletes the skill files that came in here, as soon as they are a day old. So move it as well before the next night (03:17 UTC):\n      ${command}\n`;
    assert.equal(first.err.split(said).length, 2, `said once:\n${first.err}`);
    // Again at the end of the run, where people look.
    assert.ok(first.err.includes(`! Move second (us-central1) as well before the next night (03:17 UTC):\n      ${command}\n`), first.err);
    assert.ok(first.err.lastIndexOf(command) > first.err.indexOf(said) + said.length, first.err);
    // The command moves the second one. The first is its neighbour in the new place then, and nothing is left to move.
    const second = await run((p) => ({ args: [step, ...options(command)], state: { service: twin(p, { PHD_PUBLIC_URL: home.url }), others: [mine(p, { PHD_FIRESTORE_DATABASE: "other" })], secrets: ["s", "second-setup-code", "second-cron-secret"] } }));
    assert.equal(second.code, 0, second.err);
    assert.equal(has(settingsOf(second, step === "configure" ? "run services update" : "run deploy").env, "PHD_FIRESTORE_DATABASE"), "other");
    assert.doesNotMatch(second.err, /another address of this same dashboard|as well/);
  }
});

test("a move that breaks off, one that is run again, and an update in between all say that the other address is behind", async () => {
  // The new version runs, and the check at the end finds something. What was said before the question is far above by then.
  const sick = await serve(undefined, (p) => (isCheck(p) ? [503, JSON.stringify({ ok: false, checks: [{ state: "fail", label: "Bucket", detail: "does not answer" }] })] : [200, OK]));
  const broke = await run((p) => ({ args: ["--yes", "--database", "other", "--data-copied"], state: { service: at(sick.url)(p), others: [twin(p)] } }));
  assert.equal(broke.code, 1);
  const last = broke.err.slice(broke.err.lastIndexOf("! Move second (us-central1) as well before the next night (03:17 UTC):\n"));
  assert.match(last, / --service second --database "other" --data-copied\n[^]*\nStopped: The service is running but not fully wired up/);

  // The same command once more: this dashboard has the new places already, and the other one the old ones. The key says that they are one.
  const secrets = ["s", "phd-engineer-setup-code", "phd-engineer-cron-secret"];
  const moved = (p: string, env: Env = {}) => mine(p, { PHD_PUBLIC_URL: home.url, PHD_SECRET: null, PHD_FIRESTORE_DATABASE: "other", ...env });
  for (const [env, args, files, by] of [
    [{}, [], "", " before the next night (03:17 UTC)"],
    [{ PHD_GCS_BUCKET: "new-files" }, ["--bucket", "new-files", "--files-copied"], " --bucket new-files --files-copied", ""],
  ] as const) {
    const again = await run((p) => ({ args: ["--yes", "--database", "other", "--data-copied", ...args], state: { service: moved(p, env), others: [twin(p)], secrets } }));
    assert.equal(again.code, 0, again.err);
    const command = `./deploy/deploy.sh --project ${again.project} --region us-central1 --service second --database "other" --data-copied${files}`;
    assert.match(again.err, /! second \(us-central1\) is another address of this same dashboard, and it still uses database "\(default\)" \(collections "phd_…"\)/);
    assert.ok(again.err.endsWith(`! Move second (us-central1) as well${by}:\n      ${command}\n`), again.err);
    assert.doesNotMatch(again.err, /how to part them/);
  }

  // An update between the two moves, at either address. With a key of its own the other one is a dashboard of its own.
  const both = "Both have the same encryption key, so they are one dashboard at two addresses, and only one of them has moved. Move the other one as well: deploy/README.md, \"Moving to another database\".\n";
  const apart = 'deploy/README.md says how to part them: "A second dashboard in the same project".\n';
  for (const [args, pair, words] of [
    [[], (p: string) => [moved(p), twin(p)], both],
    [["--service", "second"], (p: string) => [twin(p), moved(p)], both],
    [[], (p: string) => [moved(p), twin(p, { PHD_SECRET: { secret: "second-secret" } })], apart],
    // Two plain keys cannot be compared.
    [[], (p: string) => [moved(p, { PHD_SECRET: "x" }), twin(p, { PHD_SECRET: "x" })], apart],
  ] as const) {
    const update = await run((p) => { const [service, other] = pair(p); return { args: ["configure", ...args], state: { service, others: [other] } }; });
    assert.equal(update.code, 0, update.err);
    assert.match(update.err, /^ {2}! The dashboard [^]* delete each other's pictures and skill files, every day and for good\. /);
    assert.ok(update.err.endsWith(words), update.err);
  }
});

test("the command for the other address names the files and the prefix when they move too", async () => {
  const both = await run((p) => ({ args: ["configure", "--database", "other", "--data-copied", "--bucket", "new-files", "--files-copied"], state: { service: mine(p), others: [twin(p)] } }));
  assert.equal(both.code, 0, both.err);
  const command = `./deploy/deploy.sh --project ${both.project} --region us-central1 --service second --database "other" --data-copied --bucket new-files --files-copied`;
  // Each clean-up goes by its own bucket then, so there is no night to be afraid of.
  assert.ok(both.err.includes(`! second (us-central1) is another address of this same dashboard, and it still uses database "(default)" (collections "phd_…") and gs://${both.project}-phd-files. What people save there does not come here. So move it as well:\n      ${command}\n`), both.err);
  assert.ok(both.err.includes(`! Move second (us-central1) as well:\n      ${command}\n`), both.err);
  const second = await run((p) => ({ args: ["configure", ...options(command)], state: { service: twin(p), others: [mine(p, { PHD_GCS_BUCKET: "new-files", PHD_FIRESTORE_DATABASE: "other" })] } }));
  assert.equal(second.code, 0, second.err);
  assert.deepEqual([has(settingsOf(second).env, "PHD_FIRESTORE_DATABASE"), has(settingsOf(second).env, "PHD_GCS_BUCKET")], ["other", "new-files"]);

  const s3 = await run((p) => ({ args: ["configure", "--database", "other", "--data-copied", "--objects", "s3", "--s3-bucket", "far-files", "--s3-endpoint", "https://s3.example.com", "--files-copied"], state: { service: mine(p), others: [twin(p)], secrets: ["secret", "setup-code", "cron-secret", "s3-access-key-id", "s3-secret-access-key"].map((s) => `phd-engineer-${s}`) } }));
  assert.equal(s3.code, 0, s3.err);
  assert.match(s3.err, / --service second --database "other" --data-copied --objects s3 --s3-bucket far-files --s3-endpoint https:\/\/s3\.example\.com --files-copied\n/);
  const prefix = await run((p) => ({ args: ["configure", "--data-copied"], env: { PHD_FIRESTORE_PREFIX: "beta" }, state: { service: mine(p), others: [twin(p)] } }));
  assert.equal(prefix.code, 0, prefix.err);
  assert.ok(commands(prefix.err).includes(`PHD_FIRESTORE_PREFIX=beta ./deploy/deploy.sh --project ${prefix.project} --region us-central1 --service second --database "(default)" --data-copied`), prefix.err);
  // Also when the move is run again, and the other address has another prefix than this one.
  const again = await run((p) => ({ args: ["configure", "--data-copied"], env: { PHD_FIRESTORE_PREFIX: "beta" }, state: { service: mine(p, { PHD_SECRET: null, PHD_FIRESTORE_PREFIX: "beta" }), others: [twin(p)] } }));
  assert.equal(again.code, 0, again.err);
  assert.ok(commands(again.err).includes(`PHD_FIRESTORE_PREFIX=beta ./deploy/deploy.sh --project ${again.project} --region us-central1 --service second --database "(default)" --data-copied`), again.err);
});

test("to make the database of a move is no way to somebody else's, and a pair that shares the bucket is told where the data is now", async () => {
  const taken = await run((p) => ({ args: ["provision", "--database", "other"], state: { service: mine(p), others: [TEAM({ PHD_FIRESTORE_DATABASE: "other" })] } }));
  assert.equal(taken.code, 1);
  assert.match(taken.err, /Stopped: The dashboard team-dash \(us-central1\) keeps its data in database "other" \(collections "phd_…"\) too, but its files in gs:\/\/team-files\./);
  nothingWritten(taken);
  const pair = await run((p) => ({ args: ["provision", "--database", "other"], state: { service: mine(p), others: [TEAM({ PHD_GCS_BUCKET: `${p}-phd-files` })] } }));
  assert.equal(pair.code, 0, pair.err);
  assert.match(pair.err, /! The dashboard team-dash \(us-central1\) keeps its files in .* too, but its data in database "team-dash" \(collections "phd_…"\)\. The data of phd-engineer is in database "\(default\)" \(collections "phd_…"\)\./);
  const moved = await run((p) => ({ args: ["configure", "--database", "other", "--data-copied"], state: { service: mine(p), others: [TEAM({ PHD_GCS_BUCKET: `${p}-phd-files` })] } }));
  assert.equal(moved.code, 1, "that is no other address of this dashboard");
  nothingWritten(moved);
});

test("'a database of its own' is said only of one that the other dashboard does not use", async () => {
  const says = async (one: (p: string) => Partial<One>) => /This one gets (.*): what is in the one is not in the other\./.exec((await run((p) => ({ args: ["--service", "second"], ...one(p) }))).out)?.[1];
  assert.equal(await says((p) => ({ state: { others: [mine(p)] } })), "a database and files of its own");
  assert.equal(await says((p) => ({ env: { PHD_FIRESTORE_PREFIX: "team" }, state: { others: [mine(p)] } })), "collections and files of its own in the database of phd-engineer");
  assert.equal(await says((p) => ({ env: { PHD_FIRESTORE_PREFIX: "team" }, state: { others: [mine(p, { PHD_FIRESTORE_DATABASE: null })] } })), "collections and files of its own");
});

// ── the bucket step ──────────────────────────────────────────────────────────────────────────

test("`uploads` stops where no dashboard is found, and guesses neither an address nor a bucket", async () => {
  const elsewhere = [dashboard("phd-engineer", "asia-south1", { PHD_GCS_BUCKET: "team-files" })];
  const stop = (service: string, where: string) => `Stopped: There is no service ${service} in us-central1. This step takes the address and the bucket from the service that runs. Nothing was changed.\n  ${where}\n  To set up a bucket without a service, name both: --url https://… and --bucket NAME.\n`;
  const denied = "PERMISSION_DENIED: Permission 'run.services.list' denied on resource 'projects/acme/locations/-/services' (or resource may not exist).";
  for (const [args, state, words] of [
    [[], { others: elsewhere }, stop("phd-engineer", "It runs in asia-south1: run this again with --region asia-south1.")],
    [["--service", "second"], { others: elsewhere }, stop("second", "Name the right one with --region and --service.")],
    [[], { silentRegions: ["asia-south1"] }, stop("phd-engineer", "Where it runs could not be read (WARNING: The following Cloud Run regions did not respond: asia-south1. List results may be incomplete.). Run this again with its --region.")],
    [["--url", "https://phd.example.com"], { listError: denied }, stop("phd-engineer", `Where it runs could not be read (ERROR: (gcloud.run.services.list) ${denied}). Run this again with its --region.`)],
    [["--bucket", "team-files"], {}, stop("phd-engineer", "Name the right one with --region and --service.")],
  ] as const) {
    const r = await run(() => ({ args: ["uploads", ...args], state }));
    assert.equal(r.code, 1, r.out);
    assert.ok(r.err.includes(words), r.err);
    nothingWritten(r);
  }
  const named = await run(() => ({ args: ["uploads", "--url", "https://phd.example.com", "--bucket", "team-files"] }));
  assert.equal(named.code, 0, named.err);
  assert.deepEqual((named.state.bucket as { cors: { origin: string[] }[] }).cors[0].origin, ["https://phd.example.com"]);
  // The command for a second try is about this dashboard. It repeats what this step was given, because nothing of that is on the service.
  const second = (p: string) => dashboard("second", "us-central1", { PHD_GCS_BUCKET: `${p}-second-files` });
  for (const [args, service] of [
    [["--service", "second"], second], [["--service", "second", "--url", "https://phd.example.com"], second],
    [["--url", "https://phd.example.com", "--bucket", "team-files"], undefined],
  ] as const) {
    const later = await run((p) => ({ args: ["uploads", ...args], state: { service: service?.(p), bucketUpdateFails: true } }));
    assert.ok(later.err.includes(`Run this step again later: ./deploy/deploy.sh uploads --project ${later.project} --region us-central1 ${args.join(" ")}\n`), later.err);
  }
  // At the end of a deploy the service has all of it.
  const whole = await run((p) => ({ args: ["finish", "--url", home.url], state: { service: at(home.url)(p), bucketUpdateFails: true } }));
  assert.equal(whole.code, 0, whole.err);
});

// ── the daily job ────────────────────────────────────────────────────────────────────────────

test("a job that is there gets the address and the secret also when the question about it fails, and only a job that runs is called one", async () => {
  const job = "phd-engineer-housekeeping", ALL = ["describe", "create", "update", "describe"];
  for (const [state, verbs, said, runsDaily] of [
    [{ jobs: [job], jobDescribeFails: 1 }, ALL, `✓ job ${job} updated\n`, true],
    [{ jobs: [job], jobDescribeFails: 1, jobState: "PAUSED" }, ALL, `! The job ${job} is paused, so the clean-up runs only on days when someone opens Files.`, false],
    [{ jobs: [job], jobDescribeFails: 2, jobState: "PAUSED" }, ALL, `! Could not read whether the job ${job} is paused. If it is, the clean-up runs only on days when someone opens Files. Look at it: gcloud scheduler jobs describe ${job} --location us-central1 --project PROJECT\n`, false],
    [{ jobDescribeFails: 1 }, ["describe", "create"], `✓ job ${job} runs every day at 03:17 UTC\n`, true],
    // The job is there and runs every night, and nobody may ask about it.
    [{ jobs: [job], jobDescribeFails: 1, schedulerOff: true }, ["describe", "create"], `! Could not make the job ${job} in Cloud Scheduler (us-central1), or see whether it is there. If there is none, the clean-up runs only on days when someone opens Files, or when another computer starts it: `, false],
  ] as const) {
    home.asked.length = 0;
    const r = await run((p) => ({ args: ["finish"], state: { service: at(home.url)(p), ...state, jobs: "jobs" in state ? [...state.jobs] : [] } }));
    assert.equal(r.code, 0, r.err);
    const calls = called(r, "scheduler jobs");
    assert.deepEqual(calls.map((c) => c[c.indexOf("jobs") + 1]), verbs);
    assert.ok((r.out + r.err).includes(said.replace("PROJECT", r.project)), r.out + r.err);
    assert.equal(r.out.includes("runs every day"), said.includes("runs every day"), r.out);
    for (const c of calls.filter((x) => x.includes("update"))) assert.deepEqual([c[c.indexOf("--uri") + 1], c[c.indexOf("--update-headers") + 1]], [`${home.url}/api/cron/housekeeping`, "Authorization=Bearer stub-secret-value"]);
    // Settings, Cloud hears of a daily job only when there is one that runs.
    assert.deepEqual(home.asked.filter((a) => a.startsWith("POST ")), [`POST /api/cron/setup${runsDaily ? "?scheduled=1" : ""}`]);
  }
});

// ── the screen ───────────────────────────────────────────────────────────────────────────────

test("the costs fit the number of instances, also when it is set for the service as a whole", async () => {
  const FREE = "Costs: with no traffic this is within Google Cloud's free tier (Cloud Run scales to zero;\n  Firestore and Cloud Storage bill for what is stored and read). The project needs billing enabled.\n";
  const bills = (n: string) => `Costs: Cloud Run bills ${n} all the time, also with no traffic.\n  Firestore and Cloud Storage bill for what is stored and read. The project needs billing enabled.\n`;
  const WHOLE = "               This is set for the service as a whole. No option of this script changes it: open the service in the Cloud Run console.\n";
  const wide = (name: string, value: string) => ({ [`run.googleapis.com/${name}`]: value });
  for (const [notes, args, scale, whole, costs] of [
    [{}, [], "0 to 3 instances", "", FREE],
    [{ version: { "autoscaling.knative.dev/minScale": "1" } }, [], "1 to 3 instances", "", bills("1 instance")],
    [{}, ["--min-instances", "2"], "2 to 3 instances", "", bills("2 instances")],
    [{ service: wide("minScale", "1") }, [], "1 to 3 instances", WHOLE, bills("1 instance")],
    [{ service: wide("maxScale", "2") }, [], "0 to 2 instances", WHOLE, FREE],
    // A larger limit on the service is kept when its version has none. When both have one, the smaller one counts.
    [{ service: wide("maxScale", "20") }, [], "0 to 20 instances", "", FREE],
    [{ service: wide("maxScale", "20"), version: { "autoscaling.knative.dev/maxScale": "4" } }, [], "0 to 4 instances", "", FREE],
    [{ service: wide("maxScale", "20") }, ["--max-instances", "5"], "0 to 5 instances", "", FREE],
    [{ service: { ...wide("scalingMode", "manual"), ...wide("manualInstanceCount", "2") } }, [], "2 instances", WHOLE, bills("2 instances")],
    [{ service: { ...wide("scalingMode", "automatic"), ...wide("manualInstanceCount", "2") } }, [], "0 to 3 instances", "", FREE],
  ] as const) {
    const r = await run((p) => ({ args: [...args], state: { service: mine(p, {}, notes) } }));
    assert.ok(r.out.includes(`  Scale        ${scale}, 1Gi and 1 CPU each, at most 40 requests at a time on each\n${whole}  Allow-list `), r.out);
    assert.ok(r.out.includes(`  ${costs}`), r.out);
  }
});

test("the screen says where a database will be made, and nothing about the place of one that is there", async () => {
  const line = async (one: (p: string) => One) => /^ {2}Database {5}(.*?) {3}\(/m.exec((await run(one)).out)?.[1];
  assert.equal(await line(() => ({ args: [] })), 'Firestore "(default)" (made in us-central1 if it is not there yet)');
  assert.equal(await line(() => ({ args: ["--firestore-location", "eur3"] })), 'Firestore "(default)" (made in eur3 if it is not there yet)');
  assert.equal(await line((p) => ({ args: [], state: { service: mine(p) } })), 'Firestore "(default)"');
  // A second address: the data stays where the first one has it.
  const second = (p: string) => ["--database", "(default)", "--bucket", `${p}-phd-files`];
  assert.equal(await line((p) => ({ args: second(p), state: { others: [{ ...mine(p), metadata: { name: "phd-engineer", labels: { "cloud.googleapis.com/location": "asia-south1" } } }] } })), 'Firestore "(default)"');
});

test("the free daily quota belongs to one database of a project, whatever its name", async () => {
  const QUOTA = "Firestore's free daily quota covers one database of a project, as a rule the first one made in it.\n";
  const named = await run(() => ({ args: ["--database", "data-1"], state: { databases: {} } }));
  assert.ok(named.out.includes(QUOTA), named.out);
  assert.doesNotMatch(named.out, /billed from its first read|Only the \(default\)/);
  assert.ok(!(await run(() => ({ args: [] }))).out.includes(QUOTA), "the usual one needs no word about it");
});

test("a bucket that cannot be used is not called empty: a running dashboard has its files there", async () => {
  const open = { ...OWN_BUCKET, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "inherited" } };
  const r = await run((p) => ({ args: ["configure"], state: { service: mine(p), bucket: open } }));
  assert.equal(r.code, 1);
  assert.match(r.err, /cannot hold the app's files:\n.*\n {2}This run stored nothing in it and granted no access to it\.\n$/);
  nothingWritten(r);
});

test("the last words of a deploy can be pasted: no remark behind a command, and no gap to fill in", async () => {
  // `phd setup    # the skill, the hooks and the MCP server`: the Mac's own shell gives the words behind # to the command (#card2009).
  const r = await run((p) => ({ args: ["finish"], state: { service: at(home.url)(p) } }));
  assert.equal(r.code, 0, r.err);
  const lines = commands(r.out.slice(r.out.indexOf("  Open  ")));
  for (const c of ["phd login --url ", "phd setup", "phd link", "claude mcp add "]) assert.ok(lines.some((l) => l.startsWith(c)), `${c}: ${lines.join("\n")}`);
  for (const l of lines) assert.doesNotMatch(l, /\s#\s|<[a-z]/, l);
});

test("during a move the script names both databases that it grants, and the command that takes the old one away fits the grant", async () => {
  const both = 'can use the Firestore databases "other" and "(default)" (the running service uses that one until it has moved) and ';
  const grants = (r: Run) => called(r, "projects add-iam-policy-binding").filter((c) => c.includes("--role=roles/datastore.user"));
  const value = (args: string[], flag: string) => { const i = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`)); return args[i] === flag ? args[i + 1] : args[i].slice(flag.length + 1); };
  const moved = await run((p) => ({ args: ["--yes", "--database", "other", "--data-copied"], state: { service: at(home.url)(p) } }));
  assert.equal(moved.code, 0, moved.err);
  assert.ok(moved.out.includes(`✓ ${both}the files in gs://${moved.project}-phd-files, `), moved.out);
  assert.equal(grants(moved).length, 2);
  const said = /! The account of the dashboard can still use the old database "\(default\)"\. When everything is there in the new one, and nobody uses the old version of the dashboard any more, take that access away:\n {6}(gcloud .*)\n$/.exec(moved.err);
  assert.ok(said, moved.err);
  const [, ...take] = words(said[1]), old = grants(moved).find((c) => value(c, "--condition").includes('databases/(default)"'))!;
  assert.deepEqual(take.slice(0, 3), ["projects", "remove-iam-policy-binding", moved.project]);
  // gcloud finds a grant by these three, letter for letter.
  for (const flag of ["--member", "--role", "--condition"]) assert.equal(value(take, flag), value(old, flag));
  assert.equal(called(moved, "projects remove-iam-policy-binding").filter((c) => value(c, "--condition") !== "None").length, 0, "the script does not do it itself");

  const S3 = { PHD_OBJECTS_BACKEND: "s3", PHD_S3_BUCKET: "team-files", PHD_S3_ENDPOINT: "https://s3.example.com" };
  const s3 = await run((p) => ({ args: ["provision", "--database", "other"], state: { service: mine(p, S3), secrets: ["secret", "setup-code", "cron-secret", "s3-access-key-id", "s3-secret-access-key"].map((s) => `phd-engineer-${s}`) } }));
  assert.equal(s3.code, 0, s3.err);
  assert.ok(s3.out.includes(`✓ ${both}(next step) read its own secrets, the S3 bucket's key among them`), s3.out);
  // One database: the words of always, and nothing to take away.
  const stays = await run((p) => ({ args: ["--yes"], state: { service: at(home.url)(p) } }));
  assert.match(stays.out, /✓ can use Firestore database "\(default\)" and the files in /);
  assert.equal(stays.err, "");
  // A service of the same name in another region has the same account, and still needs the old database.
  const shared = await run((p) => ({ args: ["configure", "--database", "other", "--data-copied"], state: { service: mine(p), others: [twin(p, {}, "phd-engineer", "asia-south1")] } }));
  assert.equal(shared.code, 0, shared.err);
  assert.deepEqual(commands(shared.err).filter((c) => c.startsWith("gcloud")), []);
  assert.ok(commands(shared.err).includes(`./deploy/deploy.sh --project ${shared.project} --region asia-south1 --database "other" --data-copied`), shared.err);
});
