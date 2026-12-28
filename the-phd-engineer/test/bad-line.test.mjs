/**
 * A bad line: the dashboard answers late, breaks off in the middle of an answer, or is not there at all.
 * Nothing may be lost without a word (#card1410).
 *
 * The real commands, hooks and MCP proxy run against the fake dashboard. `cutNext` lets it carry a
 * request out and then drops the line half way through the answer.
 */
import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ApiError, createApi } from "../lib/api.mjs";
import { loadConfig, readConfigFile, saveConfig } from "../lib/config.mjs";
import { handleMessage } from "../lib/mcp.mjs";
import { offlineBrief, readableCopy } from "../lib/offlineBrief.mjs";
import { chooseBackgroundSync } from "../lib/receiver.mjs";
import { expectUpload } from "../lib/sessions.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { CLI, cleanup, makeRepo, runCli, sandbox, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_0123456789abcdef01234567";
let fake, box, repo, transcript;
// >>> WHY a dashboard for each test: a hook leaves a worker behind, and one of the test before would take the
// cut or the failure that this test planned.
beforeEach(async () => {
  fake = await startFakeDashboard({ interval: 1 });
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

  // a refusal in words that are nobody's stays one. One whose words were cut is asked for again as well
  fake.failNext.push({ match: /^POST \/api\/projects$/, status: 502, text: "<html>502</html>", times: 1 });
  await assert.rejects(api.post("/api/projects", { name: "Lab" }), (e) => e.status === 502);
  const wrong = createApi({ url: fake.url, token: "phd_dev_wrong" });
  cut(/^GET \/api\/auth\/me$/);
  await assert.rejects(wrong.get("/api/auth/me"), (e) => e.status === 401 && !!e.body);
  cut(/^GET \/api\/auth\/me$/, 2);
  await assert.rejects(wrong.get("/api/auth/me"), (e) => e.status === 0 && e.code === "network");
});

test("a refusal whose words were cut is not taken for another one", async () => {
  // 409 says from where to go on. Without it a session counted as different from the dashboard's copy, for good.
  await linkedAlready();
  cut(/claude\/sync/, 2);                             // the piece arrives, its answer does not, and neither does "I have that piece"
  assert.equal((await andWorker("SessionEnd", { reason: "exit" })).ok, false);
  assert.match((await phd(["status"])).stdout, /1 session is not sent yet/);
  await startAnother();
  assert.equal(fake.sessions.get(SESSION_A).status, "ended");
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);

  // 403 for a computer that is only paused: it got a new name, and Devices showed two of it
  updateState((s) => { delete s.registered; }, box.env);
  fake.failNext.push({ match: /^POST \/api\/devices$/, status: 403, body: { error: "Device is offline. Resume it in Devices." }, times: 9 });
  cut(/^POST \/api\/devices$/);
  assert.equal((await phd(["sync"])).code, 1);
  assert.equal(readConfigFile(box.env).deviceId, DEVICE);

  // 400 for a sign-in that nobody has approved yet
  fake.failNext.length = 0;
  cut(/^POST \/api\/oauth\/token$/);
  const r = await phd(["login", "--url", fake.url, "--no-browser"], { env: { ...box.env, XDG_CONFIG_HOME: path.join(box.root, "new") } });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Signed in/);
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

/* ── the copy on this computer ───────────────────────────────────────────────────────────── */

const PROJECT = {
  openWork: [{ ref: "card12", kind: "bug", title: "Checkout rounding", lane: "Working on it", priority: "high" }, { ref: "card13", kind: "task", title: "Print a receipt", lane: "To do", priority: null }],
  humanFeedback: [{ cardTitle: "Checkout rounding", note: "<p>Round &amp; show two digits</p>" }],
  memory: [{ content: "<p>Prices are kept in <b>paise</b>.</p>" }],
  recentLog: [{ createdAt: "2026-12-20T09:00:00.000Z", action: "Asked Claude: fix the rounding" }],
};
/** Every copy of a project that is on this computer. */
const copies = () => {
  const dir = path.join(box.configDir, "documentation");
  return existsSync(dir) ? readdirSync(dir).map((key) => path.join(dir, key, "context.json")).filter((f) => existsSync(f)) : [];
};
const hoursOld = (hours) => { const then = new Date(Date.now() - hours * 3600_000); for (const f of copies()) utimesSync(f, then, then); };
const says = (r) => (r.stdout ? JSON.parse(r.stdout) : null);

test("a session that starts while the dashboard is asleep or gone gets the copy on this computer: its age first", async () => {
  fake.context = PROJECT;
  assert.equal((await phd(["context", "sync"])).code, 0);
  hoursOld(3);
  const checked = (r, why) => {
    const { systemMessage: line, hookSpecificOutput: { additionalContext: text } } = says(r);
    assert.match(text.split("\n")[0], /copy on this computer, from 3 h ago/, why);
    assert.match(text, /# Shop \(#proj1\)/);
    assert.match(text, /Call phd_briefing once.*If you do not have that tool.*type \/mcp and reconnect phd/, "a session that begins with no connection has only the local tools");
    assert.match(text, /- #card12 \[bug, high\] \(Working on it\) Checkout rounding\n- #card13 \[task\] \(To do\) Print a receipt/);
    assert.match(text, /Round & show two digits/);
    assert.match(text, /Prices are kept in paise/);
    assert.match(text, /fix the rounding/);
    assert.ok(text.length < 3000, `${text.length} characters`);
    assert.match(line, /^PhD Engineer: the dashboard did not answer\. Claude starts with the copy on this computer, from 3 h ago\.$/);
  };

  fake.failNext.push({ match: /briefing/, status: 503, times: 1 });
  checked(await hook("SessionStart", { source: "startup" }), "a server that is starting");
  hoursOld(3);
  fake.down = true;
  const r = await hook("SessionStart", { source: "resume" }, { env: { PHD_HOOK_BUDGET_MS: "1500" } });
  checked(r, "a server that hangs");
  assert.ok(r.ms < 1500 + 1000, `within the budget of a hook (plus node starting), took ${r.ms} ms`);
  fake.down = false;
  hoursOld(3);
  await fake.close();
  checked(await hook("SessionStart", { source: "startup" }), "no connection at all");
});

test("the copy names what is in progress first, and inside an app of a bench that app's own rules and cards", async () => {
  const card = (n, lane, appRef = "sales_app") => ({ ref: `card${n}`, kind: "task", title: `Card ${n}`, lane, priority: null, appRef });
  fake.context = {
    sop: [{ id: "s1", text: "Read the card." }],
    openWork: [...Array.from({ length: 20 }, (_, i) => card(i + 1, "To do")), card(30, "To do", "stock_app"), card(40, "Working on it"), card(50, "To do", null), card(51, "Testing", null)],
    memory: [{ content: "The bench runs Python 3.14." }],
    apps: [{ name: "sales_app", sop: [{ id: "s1", text: "Read the card." }, { id: "s2", text: "<p>Run bench migrate after a changed DocType.</p>" }], memory: Array.from({ length: 9 }, (_, i) => ({ content: `Sales note ${i}` })) }],
  };
  assert.equal((await phd(["context", "sync"])).code, 0);
  const brief = (app) => offlineBrief({ cfg: loadConfig({ env: box.env }), projectId: "p_shop", root: repo, env: box.env, app }).text;
  const bench = brief(null), app = brief("sales_app");
  for (const text of [bench, app]) assert.match(text, /## Open cards\n- #card40 /);
  assert.doesNotMatch(bench, /bench migrate/);
  assert.match(app, /## Rules of sales_app only.*\n- Run bench migrate after a changed DocType\.\n\n/);
  assert.match(app, /- … 9 more/, "21 cards: the one of the other app is not among them");
  assert.match(app, /\n- 2 open cards are about the bench itself, or nobody chose their app yet: #card51, #card50\n/, "those without an app are named (#card1658)");
  assert.match(brief("new_app"), /## Open cards\n- 2 open cards are about the bench itself/, "also in an app without a card of its own");
  assert.doesNotMatch(bench, /nobody chose/, "in the bench folder they are in the list");
  assert.match(app, /- Sales note 0\n- The bench runs Python/);
});

test("a word in angle brackets is in the copy that Claude starts with, and in the one a person reads (#card1660)", async () => {
  fake.context = {
    ...PROJECT,
    sop: [{ id: "s1", text: "Name the branch `fix/<card>-<word>`." }],
    humanFeedback: [{ cardTitle: "Checkout <T> rounding", note: "<p>Run <code>git clone &lt;url&gt;</code> &amp; wait</p>" }],
    memory: [{ content: "The key is `orders/<id>/lines`, and a line ends with <br>." }, { content: "<hr><p>After a line</p>" }],
    apps: [{ name: "sales_app", sop: [{ id: "s1", text: "Name the branch `fix/<card>-<word>`." }, { id: "s2", text: "`load<T>()` gives an `Array<T>`." }], memory: [] }],
  };
  assert.equal((await phd(["context", "sync"])).code, 0);
  const brief = offlineBrief({ cfg: loadConfig({ env: box.env }), projectId: "p_shop", root: repo, env: box.env, app: "sales_app" }).text;
  const shown = readableCopy({ ...fake.context, project: { name: "Shop", ref: "proj1" } });
  for (const text of [brief, shown]) for (const words of ["`load<T>()` gives an `Array<T>`.", 'on "Checkout <T> rounding": Run git clone <url> & wait', "`orders/<id>/lines`, and a line ends with <br>.", "- After a line"]) assert.ok(text.includes(words), `${words}\n${text}`);
  assert.ok(shown.includes("`fix/<card>-<word>`"), shown);
});

test("a comment names who wrote it, in the copy that Claude starts with and in the one a person reads (#card1717)", async () => {
  fake.context = { ...PROJECT, humanFeedback: [{ cardTitle: "Checkout", note: "The total is wrong", person: "Ravi Nair" }, { cardTitle: "Receipt", note: "From before the names" }] };
  assert.equal((await phd(["context", "sync"])).code, 0);
  const brief = offlineBrief({ cfg: loadConfig({ env: box.env }), projectId: "p_shop", root: repo, env: box.env, app: null }).text;
  const shown = readableCopy({ ...fake.context, project: { name: "Shop", ref: "proj1" } });
  for (const text of [brief, shown]) assert.match(text, /\n- Ravi Nair on "Checkout": The total is wrong\n- on "Receipt": From before the names\n/);
});

test("without a copy, or when the dashboard says no, a session starts as before", async () => {
  fake.failNext.push({ match: /briefing/, status: 503, times: 1 });
  assert.equal(says(await hook("SessionStart", { source: "startup" })), null);
  assert.equal((await phd(["context", "sync"])).code, 0);
  for (const status of [403, 404]) {
    fake.failNext.push({ match: /briefing/, status, times: 1 });
    assert.equal(says(await hook("SessionStart", { source: "startup" })), null, `${status}`);
  }
  assert.equal(copies().length, 1, "a paused computer keeps its copy");
});

test("`phd context show` says how old the copy is", async () => {
  fake.context = PROJECT;
  await phd(["context", "sync"]);
  hoursOld(30);
  await fake.close();
  const r = await phd(["context", "show"]);
  assert.equal(r.code, 0, r.stderr);
  const shown = JSON.parse(r.stdout);
  assert.equal(shown.openWork.length, 2, "the whole copy, for a script");
  assert.ok(Math.abs(Date.parse(shown.asOf) - (Date.now() - 30 * 3600_000)) < 60_000, shown.asOf);
  assert.match(r.stderr, /1 d ago.*phd context sync/);
});

test("`phd context show` in a terminal is a text that a person can read, and --json gives the data there too (#card1665)", async () => {
  fake.context = { ...PROJECT, sop: [{ id: "s1", text: "Read the **notes** first." }], apps: [{ name: "shop_app", sop: [{ id: "s1", text: "Read the **notes** first." }, { id: "s2", text: "Test on two sites." }], memory: [{ content: "It has its own till." }] }, { name: "empty_app", sop: [], memory: [] }] };
  await phd(["context", "sync"]);
  const env = { ...box.env, NODE_OPTIONS: `--import=${new URL("./helpers/terminal.mjs", import.meta.url).href}` };
  const show = (...more) => runCli(["context", "show", ...more], { env, cwd: repo });
  const r = await show();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp([
    "^# .+ \\(#\\w+\\)\\n", "\\n## Rules\\n- Read the \\*\\*notes\\*\\* first\\.\\n", '\\n## What a person wrote on cards\\n- on "Checkout rounding": Round & show two digits\\n',
    "\\n## Open cards: 2\\n- #card12 \\[bug, high\\] \\(Working on it\\) Checkout rounding\\n- #card13 \\[task\\] \\(To do\\) Print a receipt\\n", "\\n## Memory\\n- Prices are kept in paise \\.\\n",
    "\\n## Rules of shop_app\\n- Test on two sites\\.\\n", "\\n## Memory of shop_app\\n- It has its own till\\.\\n", "\\n## Last entries in the log\\n- 2026-12-20 Asked Claude: fix the rounding\\n", "\\nMore is in the copy, .*phd context show --json\\n$",
  ].join("")));
  assert.match(r.stderr, /This is the copy on this computer, from /);
  assert.equal(JSON.parse((await show("--json")).stdout).openWork.length, 2);
  assert.match((await phd(["context", "sync", "--json"])).stderr, /Use phd docs sync/, "only here");
  fake.context = PROJECT;
});

test("a check that finds nothing new makes the copy new again", async () => {
  await phd(["context", "sync"]);
  hoursOld(30);
  await phd(["context", "sync"]);
  assert.match((await phd(["context", "show"])).stderr, /\ds ago/);
});

test("the copies go with the sign-in: after `phd logout`, and when the dashboard refuses it, for every project", async () => {
  const lab = makeRepo(path.join(box.root, "lab"), box.env, { "README.md": "# lab\n", ".phd.json": JSON.stringify({ project: "p_lab", url: fake.url }) });
  fake.projects.push({ id: "p_lab", ref: "proj2", name: "Lab", framework: null, frappeApp: null });
  const both = async () => {
    fake.tokens.add(TEST_TOKEN);
    saveConfig({ token: TEST_TOKEN }, box.env);
    for (const cwd of [repo, lab]) assert.equal((await phd(["context", "sync"], { cwd })).code, 0);
    assert.equal(copies().length, 2);
  };
  const refused = async (why, run) => {
    await both();
    fake.tokens.delete(TEST_TOKEN);
    await run();
    assert.deepEqual(copies(), [], why);
  };

  await both();
  assert.equal((await phd(["logout"])).code, 0);
  assert.deepEqual(copies(), []);
  assert.equal(readdirSync(path.join(box.configDir, "documentation")).filter((key) => existsSync(path.join(box.configDir, "documentation", key, "versions.json"))).length, 2, "what both sides last had in common stays: without it every page is a question");

  await refused("a session start", async () => assert.equal(says(await hook("SessionStart", { source: "startup" })), null));
  await refused("a prompt", () => hook("UserPromptSubmit", { prompt: "hello" }));
  await refused("a command", () => phd(["context", "sync"]));
  await refused("phd status", () => phd(["status"]));
  await refused("a tool of Claude's", () => handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_health", arguments: {} } }, { env: box.env, cwd: repo }));
});

test("a sync that is still running when somebody signs out leaves no copy behind", async () => {
  const key = "phd_" + "0a1b2c3d".repeat(6);             // the dashboard goes on accepting an access key, so no refusal deletes the copy
  fake.tokens.add(key);
  saveConfig({ token: key }, box.env);
  fake.slowPaths.set("/api/projects/p_shop/docs/sync", 1500);
  const running = phd(["context", "sync"]);
  assert.ok(await until(() => fake.requests.some((q) => q.query.manifest)));
  assert.equal((await phd(["logout"])).code, 0);
  await running;
  assert.deepEqual(copies(), []);
});

test("a file that macOS leaves beside the copies stops neither the sign-in nor the sign-out", async () => {
  assert.equal((await phd(["context", "sync"])).code, 0);
  writeFileSync(path.join(box.configDir, "documentation", ".DS_Store"), "Finder was here");
  let r = await phd(["login", "--url", fake.url, "--token-stdin"], { input: TEST_TOKEN });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Signed in[\s\S]*This device/);
  fake.tokens.delete(TEST_TOKEN);
  assert.match((await phd(["context", "sync"])).stderr, /did not accept this machine's token/);
  r = await phd(["logout"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(copies(), []);
});

test("a copy that phd may not delete is named, and hides neither the sign-in nor why a request was refused", { skip: process.platform === "win32" || process.getuid() === 0 }, async () => {
  assert.equal((await phd(["context", "sync"])).code, 0);
  const [copy] = copies(), named = (r) => { assert.equal(r.code, 0, r.stderr); assert.ok(r.stdout.includes(copy), r.stdout); };
  chmodSync(path.dirname(copy), 0o500);                // as after `sudo phd`: the folder belongs to somebody else
  try {
    const r = await phd(["login", "--url", fake.url, "--token-stdin"], { input: TEST_TOKEN });
    named(r);
    assert.match(r.stdout, /Signed in[\s\S]*This device/);
    fake.tokens.delete(TEST_TOKEN);
    assert.match((await phd(["git"])).stderr, /did not accept this machine's token/);
    named(await phd(["logout"]));
  } finally { chmodSync(path.dirname(copy), 0o700); }
});

test("a copy that goes while a sync runs, with a sign-in in another window, does not stop the sync", async () => {
  assert.equal((await phd(["context", "sync"])).code, 0);
  fake.reset();
  fake.slowPaths.set("/api/projects/p_shop/docs/sync", 600);
  const running = phd(["context", "sync"]);
  assert.ok(await until(() => fake.requests.some((q) => q.query.manifest)));
  rmSync(copies()[0]);
  const r = await running;
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fake.docReports.at(-1).status, "Synced");
  assert.deepEqual(copies(), [], "and is not written again");
});

/* ── sessions that ended without a connection ────────────────────────────────────────────── */

const otherSession = (n) => `0a1b2c3d-2222-4333-8444-${String(n).padStart(12, "0")}`;
const uploads = (id) => fake.calls("/api/claude/sync", "POST").filter((q) => !id || q.body.sessionId === id);
/** Run a hook and wait until the worker it started is done. → what the worker did */
async function andWorker(event, extra, opts) {
  const before = readState(box.env).lastWorker?.at;
  await hook(event, extra, opts);
  const done = await until(() => { const w = readState(box.env).lastWorker; return w && w.at !== before ? w : null; });
  assert.ok(done, `the worker of ${event} finished`);
  return done;
}
/** This computer and this folder are known to the dashboard, as after a first day of work here. */
const linkedAlready = () => andWorker("SessionStart", { source: "startup" });
const startAnother = (n = 1, opts) => andWorker("SessionStart", { session_id: otherSession(n), transcript_path: undefined, source: "startup" }, opts);
const waiting = () => Object.values(readState(box.env).sessions).filter((s) => s.waits).length;

test("a session that ended without a connection is sent when any other one starts, with its end, and once", async () => {
  await linkedAlready();
  const lab = makeRepo(path.join(box.root, "lab"), box.env, { "README.md": "# lab\n", ".phd.json": JSON.stringify({ project: "p_lab", url: fake.url }) });
  fake.projects.push({ id: "p_lab", ref: "proj2", name: "Lab", framework: null, frappeApp: null });
  await fake.close();
  assert.equal((await andWorker("SessionEnd", { reason: "exit" })).ok, false);
  await fake.comeBack();
  assert.equal(uploads().length, 0);
  assert.match((await phd(["status"])).stdout, /1 session is not sent yet.*next Claude session.*phd sync/);

  // the next session starts in another project
  const inLab = { session_id: otherSession(1), transcript_path: undefined, cwd: lab, source: "startup" };
  await hook("SessionStart", inLab, { env: { CLAUDE_PROJECT_DIR: lab } });
  const sent = await until(() => (fake.sessions.get(SESSION_A)?.status === "ended" && !waiting() ? fake.sessions.get(SESSION_A) : null));
  assert.equal(sent.raw, transcript.text);
  assert.equal(sent.projectId, "p_shop");

  const times = uploads(SESSION_A).length;
  await startAnother(2);
  assert.equal(uploads(SESSION_A).length, times, "nothing is left to send, so nothing is asked");
  assert.doesNotMatch((await phd(["status"])).stdout, /not sent yet/);
});

test("it is sent as well when background sync is on, and when the dashboard was only asleep", async () => {
  chooseBackgroundSync(box.env, true);
  await linkedAlready();
  await fake.close();
  await andWorker("SessionEnd", { reason: "exit" });
  await fake.comeBack();
  // the first request wakes the server: the brief does not come in time, the worker waits for it
  fake.slowPaths.set("/api/agent/briefing", 2500);
  await startAnother(1, { env: { PHD_HOOK_BUDGET_MS: "1500" } });
  assert.equal(fake.sessions.get(SESSION_A)?.raw, transcript.text);
  await phd(["context", "stop"]);
});

test("the worker of a session's end is killed in the middle: the session is still sent", async () => {
  await linkedAlready();
  fake.down = true;
  const job = { kind: "end", root: repo, projectId: "p_shop", sessionId: SESSION_A, cwd: repo, transcript: transcript.file };
  const worker = spawn(process.execPath, [CLI, "hook", "--worker"], { env: { ...box.env, PHD_HOOK_PAYLOAD: JSON.stringify(job) }, stdio: "ignore" });
  assert.ok(await until(waiting), "written down before anything is sent");
  worker.kill("SIGKILL");
  fake.down = false;
  await startAnother();
  assert.equal(fake.sessions.get(SESSION_A)?.status, "ended");
});

test("the first session of a computer the dashboard does not know yet is kept for later too", async () => {
  // no `phd login` here, only a token in the environment: this computer has no id before its first request
  rmSync(path.join(box.configDir, "config.json"));
  const env = { PHD_TOKEN: TEST_TOKEN, PHD_URL: fake.url };
  await fake.close();
  await andWorker("SessionEnd", { reason: "exit" }, { env });
  await fake.comeBack();
  await startAnother(1, { env });
  assert.equal(fake.sessions.get(SESSION_A)?.status, "ended");

  // its id belongs to another person's sign-in: registering gives it a new one, and then the line breaks
  updateState((s) => { delete s.registered; }, box.env);
  fake.failNext.push({ match: /^POST \/api\/devices$/, status: 403, body: { error: "this device belongs to another person" }, times: 1 }, { match: /claude\/sync/, status: 503, times: 1 });
  const second = writeTranscript(box.claudeDir, { cwd: repo, sessionId: otherSession(2) });
  await andWorker("SessionEnd", { reason: "exit", session_id: otherSession(2), transcript_path: second.file }, { env });
  await startAnother(3, { env });
  assert.equal(fake.sessions.get(otherSession(2))?.status, "ended");
});

test("after weeks without a connection: the newest sessions first, twenty at a time", async () => {
  await linkedAlready();
  const cfg = loadConfig({ env: box.env });
  for (let n = 1; n <= 23; n++) {
    const { file } = writeTranscript(box.claudeDir, { cwd: repo, count: 2, sessionId: otherSession(n) });
    expectUpload(box.env, cfg, { sessionId: otherSession(n), file, cwd: repo, root: repo, projectId: "p_shop", ended: true });
    updateState((s) => { s.sessions[otherSession(n)].waits.since = new Date(Date.UTC(2026, 10, n)).toISOString(); }, box.env);
  }
  await startAnother(100);
  assert.deepEqual([...fake.sessions.keys()].sort(), Array.from({ length: 20 }, (_, i) => otherSession(i + 4)));
  await startAnother(101);
  assert.equal(fake.sessions.size, 23);
});

test("a session that is too large for this line holds up neither the older ones nor the skills", async () => {
  await linkedAlready();
  const cfg = loadConfig({ env: box.env });
  /** Session `n` waits since day `n`. From the third on they are large. */
  const waits = (n) => {
    const { file } = writeTranscript(box.claudeDir, { cwd: repo, count: n > 2 ? 200 : 2, sessionId: otherSession(n) });
    expectUpload(box.env, cfg, { sessionId: otherSession(n), file, cwd: repo, root: repo, projectId: "p_shop", ended: true });
    updateState((s) => { s.sessions[otherSession(n)].waits.since = new Date(Date.UTC(2026, 10, n)).toISOString(); }, box.env);
  };
  for (const n of [1, 2, 3]) waits(n);
  fake.skills.set("demo-skill", { description: "A demo.", seq: 1, label: "v1", autoInstall: true, files: { "SKILL.md": "---\nname: demo-skill\ndescription: A demo.\n---\n" } });
  fake.carries = 20_000;
  const w = await startAnother(100);
  assert.deepEqual([...fake.sessions.keys()].sort(), [otherSession(1), otherSession(2)]);
  assert.ok(existsSync(path.join(box.claudeDir, "skills", "demo-skill", "SKILL.md")));
  assert.equal(w.ok, false, "and `phd status` says that something did not go through");
  assert.match((await phd(["status"])).stdout, /1 session is not sent yet/);

  // three in a row: then it is the line, and nothing more is tried this time
  for (const n of [4, 5]) waits(n);
  waits(0);
  await startAnother(101);
  assert.equal(fake.sessions.has(otherSession(0)), false);
  fake.carries = Infinity;
  await startAnother(102);
  assert.equal(fake.sessions.size, 6);
  assert.equal(waiting(), 0);
});

test("a session is left alone when it goes on, when its folder was unlinked, and when somebody else signed in", async () => {
  await linkedAlready();
  await fake.close();
  await andWorker("SessionEnd", { reason: "exit" });
  await fake.comeBack();

  // the same session is opened again: it is running, so its end is not told
  await andWorker("SessionStart", { source: "resume" });
  assert.equal(uploads(SESSION_A).length, 0);
  await startAnother();
  assert.equal(fake.sessions.get(SESSION_A).status, "active");
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);

  const left = async (n, why, change, back) => {
    const { file } = writeTranscript(box.claudeDir, { cwd: repo, count: 2, sessionId: otherSession(n) });
    expectUpload(box.env, loadConfig({ env: box.env }), { sessionId: otherSession(n), file, cwd: repo, root: repo, projectId: "p_shop", ended: true });
    change();
    const elsewhere = makeRepo(path.join(box.root, `other-${n}`), box.env, { "README.md": "# other\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
    await hook("SessionStart", { session_id: otherSession(100 + n), transcript_path: undefined, cwd: elsewhere, source: "startup" }, { env: { CLAUDE_PROJECT_DIR: elsewhere } });
    await until(() => readState(box.env).links?.[elsewhere]?.posted && readState(box.env).lastWorker?.kind === "start");
    assert.equal(fake.sessions.has(otherSession(n)), false, why);
    back();
    await startAnother(200 + n);
    assert.equal(fake.sessions.has(otherSession(n)), true, `${why}: sent once that is over`);
  };
  const link = readFileSync(path.join(repo, ".phd.json"), "utf8");
  await left(1, "unlinked", () => rmSync(path.join(repo, ".phd.json")), () => writeFileSync(path.join(repo, ".phd.json"), link));
  await left(2, "another person's sign-in", () => saveConfig({ deviceId: "dev_aaaaaaaaaaaaaaaaaaaaaaaa" }, box.env), () => saveConfig({ deviceId: DEVICE }, box.env));
});

test("`phd sync` sends what waits from other folders too, with its end", async () => {
  await linkedAlready();
  const lab = makeRepo(path.join(box.root, "lab"), box.env, { "README.md": "# lab\n", ".phd.json": JSON.stringify({ project: "p_lab", url: fake.url }) });
  fake.projects.push({ id: "p_lab", ref: "proj2", name: "Lab", framework: null, frappeApp: null });
  await fake.close();
  await andWorker("SessionEnd", { reason: "exit" });
  await fake.comeBack();
  const r = await phd(["sync", "--no-files"], { cwd: lab });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /0a1b2c3d {2}\+.*shop/);
  assert.equal(fake.sessions.get(SESSION_A).status, "ended");
  assert.equal(waiting(), 0);
});

test("`phd sync` sends them from any folder, after this folder's own", async () => {
  await linkedAlready();
  const waits = (n, count) => {
    const { file } = writeTranscript(box.claudeDir, { cwd: repo, count, sessionId: otherSession(n) });
    expectUpload(box.env, loadConfig({ env: box.env }), { sessionId: otherSession(n), file, cwd: repo, root: repo, projectId: "p_shop", ended: true });
  };
  waits(1, 2);
  const anywhere = { cwd: box.root };
  assert.match((await phd(["status"], anywhere)).stdout, /1 session is not sent yet.*phd sync/);
  let r = await phd(["sync", "--no-files"], anywhere);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fake.sessions.get(otherSession(1)).status, "ended");
  r = await phd(["sync"], anywhere);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not linked[\s\S]*phd link/, "with nothing to send it is this folder that is asked about");

  const lab = makeRepo(path.join(box.root, "lab"), box.env, { "README.md": "# lab\n", ".phd.json": JSON.stringify({ project: "p_lab", url: fake.url }) });
  fake.projects.push({ id: "p_lab", ref: "proj2", name: "Lab", framework: null, frappeApp: null });
  writeTranscript(box.claudeDir, { cwd: lab, count: 2, sessionId: otherSession(3) });
  waits(2, 200);
  fake.carries = 20_000;
  assert.equal((await phd(["sync", "--no-files"], { cwd: lab })).code, 1);
  assert.ok(fake.sessions.has(otherSession(3)), "the one that is too large for this line comes last");
  fake.carries = Infinity;
  assert.equal((await phd(["sync", "--no-files"], { cwd: lab })).code, 0);
  assert.equal(fake.sessions.get(otherSession(2)).status, "ended");
});

test("every request with this computer's sign-in names the computer, so Mark offline stops one with an access key too (#card1569)", async () => {
  await linkedAlready();
  await hook("UserPromptSubmit", { prompt: "Add a basket" });
  await andWorker("SessionEnd", { reason: "exit" });
  for (const args of [["status"], ["sync"], ["git"], ["index"], ["docs", "sync"], ["context", "sync"], ["skills", "sync"]]) await phd(args);
  await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, { env: box.env, cwd: repo });
  const signedIn = fake.requests.filter((q) => q.auth);
  assert.ok(new Set(signedIn.map((q) => q.path)).size >= 10, [...new Set(signedIn.map((q) => q.path))].join(" "));
  assert.deepEqual([...new Set(signedIn.filter((q) => q.device !== DEVICE).map((q) => `${q.method} ${q.path}`))], []);
  assert.ok(fake.requests.filter((q) => !q.auth).every((q) => q.device === null), "and nobody else learns the name");
});

// 403 is what the dashboard said until December 2026; since then these two routes say 423 (#card1433).
for (const status of [403, 423]) {
  test(`a paused computer keeps its sessions for later, and its name in Devices (${status})`, async () => {
    await linkedAlready();
    const paused = { match: /^POST \/api\/(claude\/sync|devices)$/, status, body: { error: "Device is offline. Resume it in Devices.", ...(status === 423 ? { code: "device_paused" } : {}) }, times: 99 };
    fake.failNext.push(paused);
    assert.equal((await andWorker("SessionEnd", { reason: "exit" })).ok, false);
    const second = writeTranscript(box.claudeDir, { cwd: repo, sessionId: otherSession(50) });
    await andWorker("SessionEnd", { reason: "exit", session_id: otherSession(50), transcript_path: second.file });
    assert.equal(waiting(), 2);

    const before = uploads().length;
    await startAnother();
    assert.equal(uploads().length - before, 1, "the second one would be refused as well");

    updateState((s) => { s.registered.agentVersion = "0.3.5"; }, box.env);      // an update that comes during the pause
    const r = await phd(["sync"]);
    assert.match(r.stdout + r.stderr, /Device is offline\. Resume it in Devices\./);
    assert.doesNotMatch(r.stdout + r.stderr, /phd login/, "signing in again does not help");
    assert.equal(readConfigFile(box.env).deviceId, DEVICE, "a new id would show a second computer");

    paused.times = 0;
    await startAnother();
    assert.equal(fake.sessions.get(SESSION_A)?.status, "ended");
    assert.equal(fake.sessions.get(otherSession(50))?.status, "ended");
  });
}
