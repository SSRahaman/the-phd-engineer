/**
 * Background sync, the one thing `phd` does while nobody works: who switches it on, what it asks, how it
 * ends, and what an update makes of a computer where it came on by itself (#card1407).
 *
 * The real commands and the real detached process run against the fake dashboard. `PHD_DOCS_WATCH_MS`
 * makes the minute between two checks short, so that "asks nothing" is watched over many of them.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeJsonFile } from "../lib/config.mjs";
import { tryLock } from "../lib/lock.mjs";
import { expectUpload } from "../lib/sessions.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, makeRepo, runCli, sandbox, sleep, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const EVERY = 200;
const boxes = [];
let fake;
before(async () => {
  fake = await startFakeDashboard({ projects: [{ id: "p_shop", ref: "proj1", name: "Shop" }, { id: "p_lab", ref: "proj2", name: "Lab" }] });
});
after(async () => {
  // a receiver is a process of its own: a test that fails must not leave one behind
  for (const b of boxes) await b.run(["context", "stop"]);
  await until(() => boxes.every((b) => !existsSync(b.lock)), { timeoutMs: 12_000 });
  await fake.close(); cleanup();
});

function computer() {
  const box = sandbox({ PHD_DOCS_WATCH_MS: String(EVERY) });
  const run = (args, opts = {}) => runCli(args, { env: box.env, cwd: box.root, ...opts });
  const c = { ...box, run, lock: path.join(box.configDir, "locks", "docs-watch"), note: path.join(box.configDir, "docs-watch.json") };
  c.login = async () => {
    const r = await run(["login", "--url", fake.url, "--token-stdin", "--name", "desk"], { input: TEST_TOKEN });
    assert.equal(r.code, 0, r.stderr);
  };
  /** A folder with the project's `.phd.json`, as a clone brings it. */
  c.checkout = (name, project) => makeRepo(path.join(box.root, name), box.env, { "README.md": `# ${name}\n`, ...(project ? { ".phd.json": JSON.stringify({ project, url: fake.url }) } : {}) });
  /** Open a Claude session there. → what the hook printed */
  c.start = async (repo) => {
    const { file } = writeTranscript(box.claudeDir, { cwd: repo, count: 1 });
    const r = await run(["hook", "SessionStart", "--phd-managed"], { cwd: repo, env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, input: JSON.stringify({ session_id: SESSION_A, transcript_path: file, cwd: repo, hook_event_name: "SessionStart", source: "startup" }) });
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout || "{}");
  };
  /** The same, and wait until its worker is done. */
  c.session = async (repo) => {
    const before = readState(box.env).lastWorker?.at;
    const said = await c.start(repo);
    if (!existsSync(c.note) || !JSON.parse(readFileSync(c.note, "utf8")).enabled) {
      const w = await until(() => { const w = readState(box.env).lastWorker; return w && w.at !== before && w; });
      assert.ok(w?.ok, w?.error ?? "the worker of this session start was not seen");
    }
    return said;
  };
  c.device = () => fake.devices.get(readConfigFile(box.env).deviceId);
  boxes.push(c);
  return c;
}
/** How often the dashboard was asked for a project's list of pages. */
const checks = () => fake.requests.filter((q) => q.method === "GET" && q.path.endsWith("/docs/sync")).length;
const asked = () => fake.requests.map((q) => `${q.method} ${q.path}`);

test("a computer that signs in, links, sets up and opens sessions asks nothing while nobody works", async () => {
  const c = computer();
  await c.login();
  const clone = c.checkout("shop", "p_shop");
  await c.session(clone);                            // the first session in a clone starts the worker that links it
  const lab = c.checkout("lab");
  for (const [args, cwd] of [[["link", "--project", "#proj2"], lab], [["setup", "--no-mcp", "--no-design"], lab], [["skills", "auto", "on"], lab]]) {
    const r = await c.run(args, { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /[Dd]ownloads enabled/);
  }
  await c.session(lab);
  fake.reset();
  assert.match((await c.run(["docs", "watch"])).stdout, /Background sync is off/);
  await sleep(6 * EVERY);
  assert.deepEqual(asked(), [], "nobody works, so nobody asks");
  assert.ok(!existsSync(c.lock), "no process was left behind");
  assert.equal(c.device().backgroundSync, false, "Devices can say so");
});

test("where a person switched it on it runs, comes back with the next session after a restart, and ends when they stop it", async () => {
  const c = computer();
  await c.login();
  const repo = c.checkout("shop", "p_shop");
  await c.session(repo);
  fake.reset();
  let r = await c.run(["context", "start"], { cwd: repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Background sync is on/);
  assert.equal(c.device().backgroundSync, true, "Devices is told at once");
  assert.ok(await until(() => checks() >= 3), "it looks again and again");
  assert.match((await c.run(["status"], { cwd: repo })).stdout, /background\s+sync is on/);

  // the computer restarts: the process is gone, the person's choice is not
  process.kill(JSON.parse(readFileSync(c.lock, "utf8")).pid, "SIGKILL");
  assert.match((await until(async () => { const s = (await c.run(["status"], { cwd: repo })).stdout; return /not running/.test(s) && s; })) || "", /it starts again with the next Claude session/);
  fake.reset();
  await c.session(repo);
  assert.ok(await until(() => checks() >= 2), "the next session starts it again");

  r = await c.run(["context", "stop"], { cwd: repo });
  assert.match(r.stdout, /Background sync is off/);
  assert.equal(c.device().backgroundSync, false);
  await until(() => !existsSync(c.lock));
  await c.session(repo);
  fake.reset();
  await sleep(6 * EVERY);
  assert.deepEqual(asked(), []);
  assert.match((await c.run(["status"], { cwd: repo })).stdout, /background\s+sync is off/);
});

test("on a computer that is marked offline, switching it on says what holds it up (#card1665)", async () => {
  const c = computer();
  await c.login();
  const repo = c.checkout("till", "p_shop");
  await c.session(repo);
  const paused = { match: /^POST \/api\/devices$/, status: 403, body: { error: "Device is offline. Resume it in Devices.", code: "device_paused" }, times: 99 };
  fake.failNext.push(paused);
  const r = await c.run(["context", "start"], { cwd: repo });
  paused.times = 0;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Background sync is on/, "it is on, and begins when the pause ends");
  assert.match(r.stderr, /! This computer is marked offline, so nothing is synced until you choose Resume device on http\S+\/devices\n/);
  assert.equal((await c.run(["context", "start"], { cwd: repo })).stderr, "");
  await c.run(["context", "stop"], { cwd: repo });
});

test("`phd doctor` says whether it is on, and neither answer is a problem", async () => {
  const c = computer();
  await c.login();
  const line = async () => /^.*background sync is.*$/im.exec((await c.run(["doctor"])).stdout)?.[0] ?? "";
  assert.match(await line(), /✓ background sync is off.*phd context start/);
  const older = tryLock(c.lock);                     // what a receiver of an older release looks like from outside
  assert.match(await line(), /^\s+! background sync is off, but a phd still looks for changes.*phd setup --update/);
  older.release();
  writeJsonFile(c.note, { enabled: true });
  assert.match(await line(), /^\s+! background sync is on, but it is not running/);
  assert.equal((await c.run(["context", "start"])).code, 0);
  await until(() => existsSync(c.lock));
  assert.match(await line(), /✓ background sync is on.*phd context stop/);
});

test("with a token from the environment no session starts it again, and nothing says so", async () => {
  const c = computer();
  await c.login();
  writeJsonFile(c.note, { enabled: true });
  const env = { ...c.env, PHD_TOKEN: TEST_TOKEN, PHD_URL: fake.url };
  for (const command of ["status", "doctor"]) {
    const said = (await c.run([command], { env })).stdout;
    assert.match(said, /background +sync is on, but it is not running[^\n]*phd context start/i, command);
    assert.doesNotMatch(said, /next Claude session/, command);
  }
});

/** What a computer looks like that `phd` before 0.3.6 was set up on: it told Devices nothing about background sync. */
async function oldComputer(note) {
  const c = computer();
  await c.login();
  assert.equal((await c.run(["setup", "--no-mcp", "--no-design"])).code, 0);
  updateState((s) => { s.registered.agentVersion = "0.3.5"; delete s.registered.backgroundSync; }, c.env);
  rmSync(c.note, { force: true });
  if (note) writeJsonFile(c.note, note);
  return c;
}
const OFF_NOW = /Background sync is off from now on[\s\S]*phd context start/;

test("an update turns it off where it came on by itself, says so once, and names the command that turns it on", async () => {
  for (const command of [["setup", "--update"], ["setup", "--no-mcp", "--no-design"]]) {
    const c = await oldComputer(null);
    let r = await c.run(command);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, OFF_NOW, command.join(" "));
    // >>> WHY the note is looked at: a receiver of the old release still runs, and it ends only at a written "off"
    assert.deepEqual(JSON.parse(readFileSync(c.note, "utf8")), { enabled: false });
    assert.equal(c.device().backgroundSync, false);
    r = await c.run(command);
    assert.doesNotMatch(r.stdout, /Background sync/, "said once");
  }
});

test("the name that somebody gave this computer in Devices stays after an update, and phd shows it (#card1797)", async () => {
  const c = await oldComputer(null), name = () => c.device().name, version = c.device().agentVersion;
  fake.devices.set(c.device().id, { ...c.device(), name: "Work laptop", agentVersion: "0.3.5" });      // renamed in Devices
  assert.equal((await c.run(["setup", "--update"])).code, 0);
  assert.deepEqual([name(), c.device().agentVersion], ["Work laptop", version], "phd told Devices about the update, and nothing about a name");
  assert.match((await c.run(["status"])).stdout, /device +Work laptop /);
  // a name that is given here is meant
  await c.login();
  assert.equal(name(), "desk");
  // and a dashboard that does not know this computer hears the one from here
  fake.devices.clear();
  updateState((s) => { s.registered.url = "https://other.example.com"; }, c.env);
  await c.session(c.checkout("shop", "p_shop"));
  assert.equal(name(), "desk");
});

test("an update without `phd setup`, as the plugin's: the first Claude session says it to the person, once", async () => {
  const c = await oldComputer(null);
  const repo = c.checkout("shop", "p_shop");
  const first = await c.session(repo);
  assert.match(first.systemMessage, OFF_NOW);
  assert.match(first.hookSpecificOutput.additionalContext, /standing brief/, "Claude gets its brief as always");
  assert.deepEqual(JSON.parse(readFileSync(c.note, "utf8")), { enabled: false });
  assert.deepEqual(Object.keys(await c.session(repo)), ["hookSpecificOutput"]);

  // the line is not lost when the dashboard is away at that moment
  const away = await oldComputer(null), there = away.checkout("shop", "p_shop");
  fake.failNext.push({ match: /briefing/, status: 503, times: 1 });
  assert.match((await away.session(there)).systemMessage, OFF_NOW);
});

test("of several sessions that start in the same moment, one says it", async () => {
  const c = await oldComputer(null), repo = c.checkout("shop", "p_shop");
  const said = await Promise.all(Array.from({ length: 6 }, () => c.start(repo)));
  assert.equal(said.filter((s) => OFF_NOW.test(s.systemMessage)).length, 1);
});

test("where phd cannot write, as on a full disk, a session still gets its brief, and a later one switches it off", { skip: process.platform === "win32" || process.getuid() === 0 }, async () => {
  const c = await oldComputer(null), repo = c.checkout("shop", "p_shop");
  // this session waits to be sent and goes on now, which is written down as well
  expectUpload(c.env, readConfigFile(c.env), { sessionId: SESSION_A, file: "", cwd: repo, root: repo, projectId: "p_shop", ended: true });
  const oldReceiver = tryLock(c.lock);
  chmodSync(c.configDir, 0o500);
  try {
    const said = await c.start(repo);
    assert.match(said.hookSpecificOutput?.additionalContext ?? "", /standing brief/);
    assert.equal(said.systemMessage, undefined);
  } finally { chmodSync(c.configDir, 0o700); }
  assert.match((await c.start(repo)).systemMessage, OFF_NOW);
  oldReceiver.release();
  assert.deepEqual(JSON.parse(readFileSync(c.note, "utf8")), { enabled: false });
});

test("a session start looks for new pages once, so that Claude does not begin with old ones", async () => {
  const c = computer();
  await c.login();
  const repo = c.checkout("shop", "p_shop");
  await c.session(repo);
  const page = path.join(repo, "phd documentation", "user documentation", "Prices.md"), data = Buffer.from("# Prices\n");
  fake.docs.set("user documentation/Prices.md", { id: "file-prices", path: "user documentation/Prices.md", hash: createHash("sha256").update(data).digest("hex"), updatedAt: new Date().toISOString(), sourceTime: new Date().toISOString(), data });
  fake.reset();
  await c.session(repo);
  fake.docs.clear();
  assert.equal(readFileSync(page, "utf8"), "# Prices\n");
  assert.equal(fake.requests.filter((q) => q.query.manifest).length, 2, "one look, and one more because a page came");
});

test("an update leaves the choice of a person alone, and has nothing to say on a computer where it was never on", async () => {
  for (const enabled of [true, false]) {
    const c = await oldComputer({ enabled });
    const r = await c.run(["setup", "--update"]);
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Background sync/);
    assert.deepEqual(JSON.parse(readFileSync(c.note, "utf8")), { enabled });
    assert.equal(c.device().backgroundSync, enabled);
  }
  const fresh = computer();
  await fresh.login();
  for (const command of [["setup", "--no-mcp", "--no-design"], ["setup", "--update"]]) {
    const r = await fresh.run(command);
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Background sync/);
  }
  assert.ok(!existsSync(fresh.note));
});
