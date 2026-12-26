/**
 * A bad line: the dashboard answers late, breaks off in the middle of an answer, or is not there at all.
 * Nothing may be lost without a word (#card1410).
 *
 * The real commands, hooks and MCP proxy run against the fake dashboard. `cutNext` lets it carry a
 * request out and then drops the line half way through the answer.
 */
import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ApiError, createApi } from "../lib/api.mjs";
import { saveConfig } from "../lib/config.mjs";
import { handleMessage } from "../lib/mcp.mjs";
import { cleanup, makeRepo, runCli, sandbox } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_0123456789abcdef01234567";
let fake, box, repo, transcript;
// >>> WHY a dashboard for each test: a hook leaves a worker behind, and one of the test before would take the
// cut or the failure that this test planned.
beforeEach(async () => {
  fake = await startFakeDashboard();
  box = sandbox();
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  transcript = writeTranscript(box.claudeDir, { cwd: repo, count: 4 });
});

afterEach(() => fake.close());
after(cleanup);

const phd = (args, opts = {}) => runCli(args, { env: box.env, cwd: repo, ...opts });
const hook = (event, extra = {}, opts = {}) => phd(["hook", event], {
  env: { ...box.env, CLAUDE_PROJECT_DIR: repo, ...(opts.env ?? {}) },
  input: JSON.stringify({ session_id: SESSION_A, transcript_path: transcript.file, cwd: repo, hook_event_name: event, ...extra }),
});
const cut = (match, times = 1) => fake.cutNext.push({ match, times });

/* ── an answer that breaks off ───────────────────────────────────────────────────────────── */

test("an answer that breaks off is a failed request: a read is asked for again, anything else is not", async () => {
  const api = createApi({ url: fake.url, token: TEST_TOKEN });
  cut(/^GET \/api\/projects$/);
  assert.equal((await api.get("/api/projects"))[0].name, "Shop");
  assert.equal(fake.calls("/api/projects", "GET").length, 2);

  cut(/^GET \/api\/projects$/, 2);
  await assert.rejects(api.get("/api/projects"), (e) => e instanceof ApiError && e.status === 0 && e.code === "network" && /broke off/.test(e.message));

  cut(/^POST \/api\/projects$/);
  await assert.rejects(api.post("/api/projects", { name: "Lab" }), (e) => e.code === "network" && e.neverLeft === false);
  assert.equal(fake.projects.filter((p) => p.name === "Lab").length, 1, "it was carried out, so it is not sent a second time");

  // cut where nobody notices (a proxy that closes the line), or the sign-in page of a hotel's Wi-Fi
  for (const text of ["", '[{"id":"p_shop","na', "<html>Welcome to the Wi-Fi</html>"]) {
    fake.failNext.push({ match: /^GET \/api\/projects$/, status: 200, text, times: 2 });
    await assert.rejects(api.get("/api/projects"), (e) => e.status === 0 && /was cut, or was not the dashboard's/.test(e.message), text);
  }

  // a refusal stays one, also when its words did not arrive
  cut(/^GET \/api\/auth\/me$/);
  await assert.rejects(createApi({ url: fake.url, token: "phd_dev_wrong" }).get("/api/auth/me"), (e) => e.status === 401);
});

test("a request that finds nobody never left this computer", async () => {
  const gone = await startFakeDashboard();
  const api = createApi({ url: gone.url, token: TEST_TOKEN });
  await gone.close();
  await assert.rejects(api.post("/api/projects", { name: "Lab" }), (e) => e.code === "network" && e.neverLeft === true);
});

test("a brief that breaks off is asked for again, and Claude gets it", async () => {
  cut(/briefing/);
  const r = await hook("SessionStart", { source: "startup" });
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /standing brief \(start\)/);
});

test("`phd context sync` gets over a list of pages that breaks off, and never speaks of null", async () => {
  cut(/^GET .*\/docs\/sync$/);
  let r = await phd(["context", "sync"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Synced/);
  cut(/^POST .*\/docs\/sync$/);
  r = await phd(["context", "sync"]);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /null/);
});

test("a skill's file list, its files and a pulled session that break off are asked for again", async () => {
  const guide = "every line of this guide counts\n".repeat(4000);
  fake.skills.set("demo-skill", { description: "A demo.", seq: 1, label: "v1", files: { "SKILL.md": "---\nname: demo-skill\ndescription: A demo.\n---\n", "references/guide.md": guide } });
  cut(/^GET \/api\/skills\/demo-skill\/manifest$/);
  cut(/^GET \/api\/skills\/demo-skill\/file$/);
  let r = await phd(["skills", "install", "demo-skill"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(path.join(box.claudeDir, "skills", "demo-skill", "references", "guide.md"), "utf8"), guide);

  await phd(["skills", "remove", "demo-skill"]);
  cut(/^GET \/api\/skills\/demo-skill\/file$/, 9);
  r = await phd(["skills", "install", "demo-skill"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the dashboard's answer did not arrive .*the answer broke off/);
  assert.doesNotMatch(r.stderr, /TypeError/);

  assert.equal((await phd(["sync"])).code, 0);
  cut(/^GET \/api\/claude\/sessions\/[^/]+\/raw$/);
  r = await phd(["pull", SESSION_A]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stderr, /at .*\.mjs/, "no stack trace");
});

/* ── a tool call of Claude's whose answer does not arrive ────────────────────────────────── */

test("a tool call that breaks off tells Claude what may have happened, and what to do", async () => {
  const tool = (name, annotations) => ({ name, description: name, inputSchema: { type: "object" }, annotations });
  fake.mcpTools = [
    tool("phd_get_board", { readOnlyHint: true }), tool("phd_add_card", { readOnlyHint: false, destructiveHint: false }),
    tool("phd_move_card", { readOnlyHint: false, destructiveHint: false }), tool("phd_update_card", { readOnlyHint: false, destructiveHint: true }),
  ];
  const ctx = { env: box.env, cwd: repo };
  const ask = (method, params) => handleMessage({ jsonrpc: "2.0", id: 7, method, params }, ctx);
  const sent = () => fake.calls("/api/mcp", "POST").length;
  /** Call a tool whose answer breaks off. → the words Claude reads, and how often the call was sent */
  const broken = async (name) => {
    fake.cutNext.length = 0; cut(/^POST \/api\/mcp$/, 2);
    const before = sent(), { result } = await ask("tools/call", { name, arguments: {} });
    assert.equal(result.isError, true);
    return { said: result.content[0].text, times: sent() - before };
  };

  // before the dashboard's list arrived nothing is known about a tool: the careful words
  assert.match((await broken("phd_add_card")).said, /may have carried this out.*First read the card/s);
  fake.cutNext.length = 0; cut(/^POST \/api\/mcp$/);
  assert.equal((await ask("tools/list")).result.tools.length, 8, "the list is asked for again by itself");

  const add = await broken("phd_add_card");
  assert.match(add.said, /^The dashboard may have carried this out.*Send the same call again within 10 minutes: it counts once\.$/);
  assert.equal(add.times, 1, "never repeated by itself");
  for (const name of ["phd_move_card", "phd_update_card"]) {
    const r = await broken(name);
    assert.match(r.said, /^The dashboard may have carried this out.*First read the card/);
    assert.doesNotMatch(r.said, /counts once/);
    assert.equal(r.times, 1);
  }
  const read = await broken("phd_get_board");
  assert.match(read.said, /only reads, so send it again/);
  assert.equal(read.times, 2, "a read is repeated once by itself");
  fake.cutNext.length = 0; cut(/^POST \/api\/mcp$/);
  assert.equal((await ask("tools/call", { name: "phd_get_board", arguments: {} })).result.isError, undefined);

  // the platform gave up on the server: it may have been at work
  fake.failNext.push({ match: /^POST \/api\/mcp$/, status: 504, text: "<html>504</html>", times: 1 });
  assert.match((await ask("tools/call", { name: "phd_add_card", arguments: {} })).result.content[0].text, /may have carried this out.*counts once/);

  const gone = await startFakeDashboard();
  saveConfig({ url: gone.url }, box.env);
  await gone.close();
  const { result } = await ask("tools/call", { name: "phd_add_card", arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^This call never left the computer, so nothing was changed/);
  assert.doesNotMatch(result.content[0].text, /may have/);
});
