import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { called, deploy, EXISTING } from "./secDeploy2Harness";

/*
  The last step of deploy/deploy.sh asks the running service how it is (`self_check`). When it stops, the sentence has to be true:
  "(see above)" only where a mark stands above, and else what came back and where the logs are (#card1675).
*/

let service: Server, answer: { status: number; body: string } | null;      // null: the line breaks off
let asked: string[] = [];      // what the script asked the service, in order
const url = () => { const a = service.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };
before(async () => {
  service = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const now = req.url?.startsWith("/api/cron/setup") ? answer : { status: 200, body: '{"ok":true}' };
    if (!now) return req.socket.destroy();
    res.writeHead(now.status); res.end(now.body);
  });
  await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
});
after(() => { service?.close(); });
const ask = async (status: number, body: unknown) => {
  answer = status ? { status, body: typeof body === "string" ? body : JSON.stringify(body) } : null;
  return deploy(["status", "--url", url()], { state: EXISTING });
};
const ROW = { state: "ok", label: "Database", detail: "answers" };

test("a check that failed is marked above, and the last sentence points at it", async () => {
  const good = await ask(200, { ok: true, checks: [ROW] });
  assert.equal(good.code, 0, good.err);
  assert.match(good.out, /✓ Database: answers/);
  const bad = await ask(503, { ok: false, checks: [ROW, { state: "fail", label: "Bucket", detail: "does not answer", fix: "Run the whole deploy again." }] });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /✗ Bucket: does not answer\n +→ Run the whole deploy again\./);
  assert.match(bad.err, /Stopped: The service is running but not fully wired up \(see above\)\. Fix what is marked/);
});

test("an answer without a list of checks is shown, and nothing points at marks that are not there", async () => {
  for (const [status, body, shown] of [
    [502, "<html>\n  <title>Bad gateway</title>\n</html>", "it answered 502: <html> <title>Bad gateway</title> </html>"],
    [403, { error: "forbidden" }, 'it answered 403: {"error":"forbidden"}'],
    [200, { ok: true }, 'it answered 200: {"ok":true}'],
    [503, { ok: false, checks: [] }, 'it answered 503: {"ok":false,"checks":[]}'],
    [200, "[]", "it answered 200: []"],
    [200, "null", "it answered 200: null"],
    [500, "", "it answered 500: nothing"],
    [0, "", "it did not answer"],
  ] as const) {
    const r = await ask(status, body), what = `${status} ${JSON.stringify(body)}`;
    assert.equal(r.code, 1, what);
    assert.ok(r.out.includes(`  ! ${shown}\n`), `${what}\n${r.out}${r.err}`);
    assert.match(r.err, /Stopped: The service is running, but it did not say whether everything is wired up\. .*gcloud run services logs read/, what);
    assert.doesNotMatch(r.out + r.err, /see above|marked|Traceback/, what);
  }
});

test("the daily clean-up is set up and never started by a deploy, and the page hears that it is set up (#card1921)", async () => {
  answer = { status: 200, body: JSON.stringify({ ok: true, checks: [ROW] }) };
  const job = "phd-engineer-housekeeping", finish = (state: object, more: string[] = ["--url", url()]) => { asked = []; return deploy(["finish", ...more], { state: { ...EXISTING, service: {}, ...state } }); };
  const verbs = (r: Awaited<ReturnType<typeof finish>>) => called(r, "scheduler jobs").map((c) => c[c.indexOf("jobs") + 1]);
  const posts = () => asked.filter((a) => a.startsWith("POST "));
  for (const [state, wanted] of [[{}, ["describe", "create"]], [{ jobs: [job] }, ["describe", "update"]]] as const) {
    const r = await finish(state);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(verbs(r), wanted);
    assert.deepEqual(posts(), ["POST /api/cron/setup?scheduled=1"], "what a wrong deploy finds unused stays until somebody could look");
  }
  // No job: said, with what to do, and the page is not told that there is one.
  const none = await finish({ schedulerOff: true });
  assert.equal(none.code, 0, none.err);
  assert.deepEqual(verbs(none), ["describe", "create"]);
  assert.match(none.err, /Could not make the job phd-engineer-housekeeping in Cloud Scheduler \(us-central1\), or see whether it is there\. .* deploy\/README\.md, "The daily clean-up without Cloud Scheduler"\./);
  assert.deepEqual(posts(), ["POST /api/cron/setup"]);
  const refused = await finish({ jobs: [job], schedulerOff: true });
  assert.equal(refused.code, 0, refused.err);
  assert.match(refused.err, /Could not update the job phd-engineer-housekeeping in Cloud Scheduler \(us-central1\)\./);
  assert.deepEqual(posts(), ["POST /api/cron/setup"]);
  // Somebody paused it, perhaps on purpose: it stays so, and nobody is told that a run is coming. A visit to Files still starts one. "Nothing
  // starts the clean-up" stood here, and whoever had paused the job to keep the Bin lost it the next day (#card2088).
  const paused = await finish({ jobs: [job], jobState: "PAUSED" });
  assert.equal(paused.code, 0, paused.err);
  assert.deepEqual(verbs(paused), ["describe", "update"]);
  assert.match(paused.err, /is paused, so the clean-up runs only on days when someone opens Files\. .* enter 0 for both under Settings, Files\. To let the job run again: gcloud scheduler jobs resume phd-engineer-housekeeping --location us-central1 /);
  assert.deepEqual(posts(), ["POST /api/cron/setup"]);
});

test("the whole deploy ends in this order: the service, the job of the clean-up at an address that answers, one self-check (#card1921)", async () => {
  answer = { status: 200, body: JSON.stringify({ ok: true, checks: [ROW] }) };
  // A new dashboard, and an update that names a silent address: there the one that Cloud Run reports counts.
  for (const [at, state] of [[url(), {}], ["http://127.0.0.1:9", { service: {}, reportedUrl: url() }]] as const) {
    asked = [];
    const r = await deploy(["--yes", "--url", at], { state: { ...EXISTING, ...state } });
    assert.equal(r.code, 0, r.err);
    const order = r.calls.map((c) => c.filter((a) => !a.startsWith("-")).join(" ")).filter((c) => /run deploy |jobs create /.test(c)).map((c) => (c.includes("run deploy") ? "deploy" : "job"));
    assert.deepEqual(order, ["deploy", "job"]);
    const [job] = called(r, "scheduler jobs create");
    assert.equal(job[job.indexOf("--uri") + 1], `${url()}/api/cron/housekeeping`);
    assert.deepEqual(asked.filter((a) => a.startsWith("POST ")), ["POST /api/cron/setup?scheduled=1"]);
  }
});

test("where Cloud Run has no Cloud Scheduler, the job of the clean-up is in a region nearby (#card1921)", async () => {
  answer = { status: 200, body: JSON.stringify({ ok: true, checks: [ROW] }) };
  const at = (c: string[]) => `${c[c.indexOf("jobs") + 1]} ${c[c.indexOf("--location") + 1]}`;
  for (const [region, regions, wanted] of [
    ["europe-north1", ["asia-east1", "europe-west1", "europe-west2", "us-central1"], "europe-west1"],
    ["africa-south1", ["asia-east1", "europe-west1"], "europe-west1"],
    ["us-central1", ["us-central1", "us-east1"], "us-central1"],
  ] as const) {
    const r = await deploy(["finish", "--url", url(), "--region", region], { state: { ...EXISTING, service: {}, schedulerRegions: regions } });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(called(r, "scheduler jobs").map(at), [`describe ${wanted}`, `create ${wanted}`]);
    assert.equal(r.out.includes(`(${region} has no Cloud Scheduler, so the job is in ${wanted})`), region !== wanted, r.out);
  }
});

test("the job gets the address that answers, not the one that was assumed (#card1921)", async () => {
  answer = { status: 200, body: JSON.stringify({ ok: true, checks: [ROW] }) };
  // Cloud Run reports the real address. The assumed one is a port on which nobody listens.
  const r = await deploy(["finish", "--url", "http://127.0.0.1:9"], { state: { ...EXISTING, service: {}, reportedUrl: url() } });
  assert.equal(r.code, 0, r.err);
  const uri = (c: string[]) => c[c.indexOf("--uri") + 1];
  assert.deepEqual(called(r, "scheduler jobs create").map(uri), [`${url()}/api/cron/housekeeping`]);
});
