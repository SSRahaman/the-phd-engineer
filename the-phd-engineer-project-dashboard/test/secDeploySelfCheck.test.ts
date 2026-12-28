import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { deploy, EXISTING } from "./secDeploy2Harness.ts";

/*
  The last step of deploy/deploy.sh asks the running service how it is (`self_check`). When it stops, the sentence has to be true:
  "(see above)" only where a mark stands above, and else what came back and where the logs are (#card1675).
*/

let service: Server, answer: { status: number; body: string } | null;      // null: the line breaks off
const url = () => { const a = service.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };
before(async () => {
  service = createServer((req, res) => {
    const now = req.url === "/api/cron/setup" ? answer : { status: 200, body: "{}" };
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
    [401, { error: "unauthorized" }, 'it answered 401: {"error":"unauthorized"}'],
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
