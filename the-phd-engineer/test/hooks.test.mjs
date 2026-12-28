/**
 * Every hook event, end to end: the real CLI as a child process, the JSON Claude Code would
 * write on stdin, a fake dashboard — and the two cases a hook must survive without a trace:
 * "the server is down" and "this folder is not linked".
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { LIVE_GAP_MS } from "../lib/liveTick.mjs";
import { tryLock } from "../lib/lock.mjs";
import { installHooks } from "../lib/settings.mjs";
import { ensureImport, removeImport } from "../lib/sop.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, sleep, until, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { appendLines, SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_0123456789abcdef01234567";
let fake, box, repo, transcript;

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.sessions.clear(); fake.devices.clear(); fake.git.clear(); fake.prompts.length = 0; fake.links.length = 0;
  fake.down = false; fake.delayMs = 0; fake.failNext.length = 0; fake.feedback.length = 0;
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  transcript = writeTranscript(box.claudeDir, { cwd: repo, count: 4 });
});

const hook = (event, extra = {}, opts = {}) => runCli(["hook", event], {
  env: { ...box.env, CLAUDE_PROJECT_DIR: opts.projectDir ?? repo, ...(opts.env ?? {}) }, cwd: opts.cwd ?? repo,
  input: JSON.stringify({ session_id: SESSION_A, transcript_path: transcript.file, cwd: opts.cwd ?? repo, permission_mode: "default", hook_event_name: event, ...extra }),
});
const workerDone = (kind) => until(() => { const w = readState(box.env).lastWorker; return w && w.kind === kind ? w : null; });
/** What Claude Code sends after a tool call, beside the common fields. */
const TOOL = { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: "ok" }, tool_use_id: "toolu_test_0001" };
/** The file whose time says when this session's upload was last started from PostToolUse. */
const stamp = (sessionId = SESSION_A) => path.join(box.configDir, "live", `s-${sessionId}`);
/** Make the stamp as old as the gap, so the next PostToolUse is due — the tests' clock. */
const ageStamp = (ms = LIVE_GAP_MS + 1000) => { const t = (Date.now() - ms) / 1000; utimesSync(stamp(), t, t); };

test("SessionStart (startup): prints the brief as additionalContext, writes .phd/SOP.md, imports it from CLAUDE.md", async () => {
  const r = await hook("SessionStart", { source: "startup" });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ["hookSpecificOutput"]);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /standing brief \(start\)[\s\S]*1\. Read the card before you start\./);
  assert.ok(out.hookSpecificOutput.additionalContext.length < 10_000);

  const q = fake.calls("/api/agent/briefing", "GET")[0];
  assert.deepEqual(q.query, { project: "p_shop", session: SESSION_A, event: "start" });
  assert.equal(q.auth, `Bearer ${TEST_TOKEN}`);

  const sop = readFileSync(path.join(repo, ".phd", "SOP.md"), "utf8");
  assert.match(sop, /^<!-- Managed by the PhD Engineer dashboard/);
  assert.match(sop, /3\. Never push to main\./);
  assert.equal(readFileSync(path.join(repo, "CLAUDE.md"), "utf8"), "<!-- phd:begin — managed by phd (The PhD Engineer). This block is rewritten; edit the SOP in the dashboard. -->\n@.phd/SOP.md\n<!-- phd:end -->\n");

  // the detached worker registered the device and told the dashboard where this checkout lives
  const w = await workerDone("start");
  assert.equal(w.ok, true, w.error);
  assert.equal(fake.devices.get(DEVICE).paths.p_shop, repo);
  assert.ok(r.ms < 3000, `fast (${r.ms} ms)`);
});

test("SessionStart after resume and after COMPACTION asks for that event; the SOP file follows sopHash", async () => {
  await hook("SessionStart", { source: "startup" });
  fake.reset();
  let r = await hook("SessionStart", { source: "resume" });
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /standing brief \(resume\)/);
  r = await hook("SessionStart", { source: "compact" });
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /standing brief \(compact\)/);
  r = await hook("SessionStart", { source: "clear" });
  assert.deepEqual(fake.calls("/api/agent/briefing").map((q) => q.query.event), ["resume", "compact", "start"]);

  // a hand edit survives while the SOP is unchanged (the hash matches)…
  const file = path.join(repo, ".phd", "SOP.md");
  writeFileSync(file, readFileSync(file, "utf8") + "local note\n");
  await hook("SessionStart", { source: "resume" });
  assert.match(readFileSync(file, "utf8"), /local note/);
  // …and the file is rewritten as soon as the SOP changes on the dashboard
  fake.sop.push("Ask before deleting data.");
  await hook("SessionStart", { source: "resume" });
  const sop = readFileSync(file, "utf8");
  assert.match(sop, /4\. Ask before deleting data\./);
  assert.doesNotMatch(sop, /local note/);
  fake.sop.pop();
});

test("CLAUDE.md: the managed block is appended to an existing file, never duplicated, and removed alone", () => {
  const mine = "# My project\n\nMy own rules.\n";
  writeFileSync(path.join(repo, "CLAUDE.md"), mine);
  assert.equal(ensureImport(repo).changed, true);
  assert.equal(ensureImport(repo).changed, false, "idempotent");
  const text = readFileSync(path.join(repo, "CLAUDE.md"), "utf8");
  assert.ok(text.startsWith(mine), "the user's text is untouched");
  assert.equal(text.split("@.phd/SOP.md").length, 2, "one import");
  assert.equal(removeImport(repo), true);
  assert.equal(readFileSync(path.join(repo, "CLAUDE.md"), "utf8"), mine, "exactly the block is gone");

  // a hand-written import is respected; .claude/CLAUDE.md gets a path relative to itself
  writeFileSync(path.join(repo, "CLAUDE.md"), "@.phd/SOP.md\n");
  assert.equal(ensureImport(repo).changed, false);
  removeImport(repo);
  writeTree(repo, { ".claude/CLAUDE.md": "# nested\n" });
  writeFileSync(path.join(repo, "CLAUDE.md"), ""); // an empty top-level file still wins: it exists
  assert.equal(ensureImport(repo).file, path.join(repo, "CLAUDE.md"));
});

test("UserPromptSubmit: logs the prompt and prints the digest (≤ 900 chars), including fresh feedback", async () => {
  fake.feedback.push("please keep the old API working");
  const r = await hook("UserPromptSubmit", { prompt: "fix the rounding bug in checkout" });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "UserPromptSubmit");
  assert.match(out.additionalContext, /standing SOP, follow every step:\n1\. Read the card/);
  assert.match(out.additionalContext, /please keep the old API working/);
  assert.ok(out.additionalContext.length <= 900);
  assert.deepEqual(fake.prompts, [{ projectId: "p_shop", sessionId: SESSION_A, prompt: "fix the rounding bug in checkout", deviceId: DEVICE }]);
  assert.equal(fake.calls("/api/agent/prompt").length, 1, "one request");
});

test("UserPromptSubmit: the log gets what the person typed, not the notices and paste marks of Claude Code", async () => {
  const logged = async (prompt) => {
    fake.prompts.length = 0;
    const r = await hook("UserPromptSubmit", { prompt });
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /standing SOP/, "Claude gets its reminder either way");
    return fake.prompts.map((p) => p.prompt);
  };
  const notice = "<task-notification>\n<task-id>b1x2</task-id>\n<status>completed</status>\n<summary>Background command \"Run the tests\" completed (exit code 0)</summary>\n</task-notification>";
  assert.deepEqual(await logged(notice), [], "a notice is nobody's prompt");
  assert.deepEqual(await logged(`${notice}\n${notice}`), []);
  const frame = "[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event.\nNo human input has been received.\n\n";
  assert.deepEqual(await logged(frame + notice), [], "Claude Code puts these lines before it for the model");
  assert.deepEqual(await logged(`${frame}What does this mean?`), [`${frame}What does this mean?`], "a person who asks about them is logged");

  const paste = (id, text) => `<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">`;
  assert.deepEqual(await logged(`Why does this fail?\n${paste("1", "Error: no such file\n  at line 3")}\nand this\n${paste("2", "exit 1")}`), ["Why does this fail?\nError: no such file\n  at line 3\nand this\nexit 1"]);
  assert.deepEqual(await logged(paste("1", "only pasted")), ["only pasted"]);
  assert.deepEqual(await logged(paste("1", "x".repeat(9000))), ["x".repeat(8000)], "the lines are gone before the text is cut");
  assert.deepEqual(await logged(`${paste("1", "x".repeat(9000))}\nWhy does this fail?`), [`Why does this fail?\n\n${"x".repeat(7979)}`], "what the person wrote comes first (#card1799)");
  const whole = (request) => `# Shop - standing prompt\n\n${"Read the code first. ".repeat(500)}\n\n_____\n## 2. Request\n\n${request}\n\n_____\n## 3 — Standard Instruction WHEN Work Is Done\n\nSay what is left.`;
  assert.deepEqual(await logged(paste("1", whole("Add a Print button"))), ["Add a Print button"], "of a project's whole prompt it is the request in it");
  assert.deepEqual(await logged(paste("1", whole("_(describe the request, or paste a card)_"))), ["(the whole prompt of the project, with nothing under 2. Request)"]);
  assert.deepEqual(await logged("   "), [], "blanks are no question");
  // the dashboard takes words that begin with "/" for a command, and keeps none of those
  assert.deepEqual(await logged(paste("1", "/work/shop/a.txt")), [paste("1", "/work/shop/a.txt")], "a pasted path is not lost");

  for (const same of [
    "fix the rounding", "what is a <task-notification> for?", 'why is <pasted_content id="1"> in the log?', 'the line\n<pasted_content id="1">\nstands there alone',
  ]) assert.deepEqual(await logged(same), [same]);
  assert.deepEqual(await logged("/compact keep the card"), [], "a slash command is not a request");
  assert.equal(fake.calls("/api/agent/prompt").at(-1).body.prompt, "/compact keep the card", "the dashboard decides that, as before");

  const many = '<pasted_content id="1">\n'.repeat(40_000);
  const { ms } = await hook("UserPromptSubmit", { prompt: many });
  assert.ok(ms < 15_000, `${ms} ms: a million characters of open marks do not hold Claude up`);
});

test("UserPromptSubmit: an over-long digest is clamped to the budget, and never through an emoji", async () => {
  const digest = async (step) => {
    fake.sop.push(step);
    const r = await hook("UserPromptSubmit", { prompt: "hello" });
    fake.sop.pop();
    return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  };
  const text = await digest("x".repeat(3000));
  assert.equal(text.length, 900);
  assert.ok(text.endsWith("…"));
  // An emoji is two characters: with one letter more in front of them the cut falls inside one, before or after that letter.
  const [even, odd] = [await digest("🙂".repeat(1500)), await digest(`x${"🙂".repeat(1500)}`)];
  assert.deepEqual([even.endsWith("🙂…"), odd.endsWith("🙂…"), even.length + odd.length], [true, true, 1799], "one of the two is shorter by one character");
});

test("PreCompact: uploads the transcript and prints NOTHING (stdout would become compaction instructions)", async () => {
  const r = await hook("PreCompact", { trigger: "auto", custom_instructions: "" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  await until(() => fake.sessions.get(SESSION_A)?.byteCount === Buffer.byteLength(transcript.text));
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);
  assert.equal(fake.sessions.get(SESSION_A).projectId, "p_shop");
});

test("Stop: returns at once; the detached worker uploads the transcript and a git snapshot — at most one snapshot a minute", async () => {
  const r = await hook("Stop", { stop_hook_active: false, last_assistant_message: "done" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  assert.ok(r.ms < 1500, `the hook itself does not wait for the upload (${r.ms} ms)`);

  const w = await workerDone("stop");
  assert.equal(w.ok, true, w.error);
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);
  const snaps = fake.git.get("p_shop");
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].deviceId, DEVICE);
  assert.equal(snaps[0].repos[0].branch, "main");
  assert.equal(snaps[0].repos[0].root, repo);
  assert.equal(snaps[0].repos[0].dirty, false);
  assert.equal(snaps[0].repos[0].lastCommit.subject, "first commit");
  assert.ok(fake.claudeFiles.has(DEVICE), "the .claude files report went with it");
  assert.deepEqual(w.did.map((d) => d.split(":")[0]), ["device", "link", "sync", "git", "files"]);

  // a second Stop within the minute: the transcript is synced again, git is not
  const before = readState(box.env).lastWorker.at;
  await hook("Stop", { stop_hook_active: false });
  await until(() => readState(box.env).lastWorker.at !== before);
  assert.equal(fake.git.get("p_shop").length, 1, "one git snapshot per 60 s per project");
});

test("SessionEnd: the final sync marks the session ended", async () => {
  const r = await hook("SessionEnd", { reason: "prompt_input_exit" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  assert.ok(r.ms < 1500, `inside Claude Code's 1.5 s SessionEnd budget (${r.ms} ms)`);
  const w = await workerDone("end");
  assert.equal(w.ok, true, w.error);
  const s = fake.sessions.get(SESSION_A);
  assert.equal(s.raw, transcript.text);
  assert.equal(s.status, "ended");
  const posts = fake.calls("/api/claude/sync");
  assert.deepEqual([posts.at(-1).body.event, posts.at(-1).body.chunk], ["end", ""]);
});

test("PostToolUse: returns at once and prints nothing; the detached worker uploads the turn SO FAR — no end mark, no git snapshot", async () => {
  // the turn is still running: one more line is being written and is not complete yet
  appendFileSync(transcript.file, '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"half a li');
  const r = await hook("PostToolUse", TOOL);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  assert.ok(r.ms < 1500, `the hook itself does not wait for the upload (${r.ms} ms)`);

  const w = await workerDone("live");
  assert.equal(w.ok, true, w.error);
  const s = fake.sessions.get(SESSION_A);
  assert.equal(s.raw, transcript.text, "every complete line, and not the half-written one");
  assert.notEqual(s.status, "ended");
  assert.ok(fake.calls("/api/claude/sync").every((c) => c.body.event == null), "a mid-turn upload never says the session ended");
  assert.equal(fake.git.get("p_shop"), undefined, "the git snapshot belongs to the end of a turn");
  assert.deepEqual(w.did.map((d) => d.split(":")[0]), ["device", "link", "sync", "files"]);
  assert.ok(existsSync(stamp()), "the slot was taken");
});

test("PostToolUse is throttled per session: a second tool call inside the gap sends nothing, the first one after it sends what is new", async () => {
  await hook("PostToolUse", TOOL);
  await workerDone("live");
  await until(() => fake.sessions.get(SESSION_A)?.raw === transcript.text);
  const sent = fake.calls("/api/claude/sync").length;
  const first = readState(box.env).lastWorker.at;

  const more = appendLines(transcript.file, { count: 3, from: 50, cwd: repo });
  for (let i = 0; i < 3; i++) {
    const r = await hook("PostToolUse", TOOL, { env: { PHD_DEBUG: "1" } });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], "inside the gap the hook leaves before it has anything to say, even with PHD_DEBUG=1");
  }
  await sleep(1200);                                  // longer than a worker would need (it waits 400 ms, then uploads)
  assert.equal(fake.calls("/api/claude/sync").length, sent, "no request inside the gap");
  assert.equal(readState(box.env).lastWorker.at, first, "no worker inside the gap");
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);

  ageStamp();                                          // …the gap has passed
  const r = await hook("PostToolUse", TOOL);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  await until(() => fake.sessions.get(SESSION_A).raw === transcript.text + more);
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text + more, "only the new lines went up, appended at the right offset");
  assert.equal(fake.calls("/api/claude/sync").at(-1).body.offset, Buffer.byteLength(transcript.text));
  await until(() => readState(box.env).lastWorker.at !== first);      // let that worker finish before the next test starts
});

test("PostToolUse takes the slot BEFORE it looks at the sign-in or the link: a machine with nothing to upload pays for that look once per gap", async () => {
  // not linked
  const elsewhere = makeRepo(path.join(box.root, "unlinked"), box.env);
  let r = await hook("PostToolUse", TOOL, { cwd: elsewhere, projectDir: elsewhere, env: { PHD_DEBUG: "1" } });
  assert.deepEqual([r.code, r.stdout], [0, ""]);
  assert.match(r.stderr, /not linked/, "the first call looked");
  assert.ok(existsSync(stamp()), "and took the slot although there was nothing to upload");
  r = await hook("PostToolUse", TOOL, { cwd: elsewhere, projectDir: elsewhere, env: { PHD_DEBUG: "1" } });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], "the next call does not look again");

  // not signed in
  saveConfig({ token: null }, box.env);
  ageStamp();
  r = await hook("PostToolUse", TOOL, { env: { PHD_DEBUG: "1" } });
  assert.match(r.stderr, /not signed in/);
  r = await hook("PostToolUse", TOOL, { env: { PHD_DEBUG: "1" } });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  assert.equal(fake.requests.length, 0, "nothing left the machine");
});

test("PostToolUse without a usable session id, or with garbage on stdin, does nothing and leaves no file behind", async () => {
  for (const session_id of ["", "short", "../../etc/passwd", "a".repeat(121), 42, null]) {
    const r = await hook("PostToolUse", { ...TOOL, session_id }, { env: { PHD_DEBUG: "1" } });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], JSON.stringify(session_id));
  }
  const garbage = await runCli(["hook", "PostToolUse"], { env: { ...box.env, PHD_DEBUG: "1" }, cwd: repo, input: "{not json" });
  assert.deepEqual([garbage.code, garbage.stdout, garbage.stderr], [0, "", ""]);
  assert.equal(existsSync(path.join(box.configDir, "live")), false);
  assert.equal(fake.requests.length, 0);
});

test("PostToolUse while another upload of this session is running: the worker leaves at once — it does not queue behind it", async () => {
  // >>> WHY: Stop waits up to 20 s for this lock, because it carries the end of a turn. A mid-turn
  // upload that waited as well would stand in line in front of it, once per gap, for nothing:
  // what is on disk is already on its way.
  const lock = tryLock(path.join(box.configDir, "locks", `session-${SESSION_A}.lock`));
  assert.ok(lock, "this test holds the session's upload lock");
  try {
    const t0 = Date.now();
    await hook("PostToolUse", TOOL);
    const w = await workerDone("live");
    assert.ok(w, "the worker finished well inside the 20 s a Stop would wait");
    assert.ok(w.did.includes("sync:busy:0"), w.did.join(", "));
    assert.ok(Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
    assert.equal(fake.calls("/api/claude/sync").length, 0);
  } finally { lock.release(); }
});

test("SessionEnd forgets the stamp, so a resumed session uploads at its first tool call", async () => {
  await hook("PostToolUse", TOOL);
  await workerDone("live");
  assert.ok(existsSync(stamp()));
  await hook("SessionEnd", { reason: "prompt_input_exit" });
  assert.equal(existsSync(stamp()), false);
  await workerDone("end");
});

test("plugin + `phd setup` together, after a tool call: the unmarked hook stands down WITHOUT taking the slot, the marked one uploads", async () => {
  installHooks(box.env, { cli: "/anywhere/cli.mjs" });
  const input = JSON.stringify({ session_id: SESSION_A, transcript_path: transcript.file, cwd: repo, hook_event_name: "PostToolUse", ...TOOL });
  const env = { ...box.env, CLAUDE_PROJECT_DIR: repo };
  const plugin = await runCli(["hook", "PostToolUse"], { env, cwd: repo, input });
  assert.deepEqual([plugin.code, plugin.stdout, plugin.stderr], [0, "", ""]);
  assert.equal(existsSync(stamp()), false, "a hook that stands down must not use up the slot of the one that works");
  const managed = await runCli(["hook", "PostToolUse", "--phd-managed"], { env, cwd: repo, input });
  assert.deepEqual([managed.code, managed.stdout, managed.stderr], [0, "", ""]);
  const w = await workerDone("live");
  assert.equal(w.ok, true, w.error);
  assert.equal(fake.sessions.get(SESSION_A).raw, transcript.text);
});

test("not linked: every event is a silent no-op — no output, no request, exit 0", async () => {
  const elsewhere = makeRepo(path.join(box.root, "unlinked"), box.env);
  for (const [event, extra] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "hi" }], ["PostToolUse", TOOL], ["PreCompact", {}], ["Stop", {}], ["SessionEnd", {}]]) {
    const r = await hook(event, extra, { cwd: elsewhere, projectDir: elsewhere });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], event);
    assert.ok(r.ms < 1500, `${event} is quick (${r.ms} ms)`);
  }
  assert.equal(fake.requests.length, 0, "nothing left the machine");
  assert.equal(existsSync(path.join(elsewhere, "CLAUDE.md")), false);
});

test("a conversation stays on this computer when Claude was started in a folder that is not linked here, also with the shell in a linked one (#card1797)", async () => {
  const secret = makeRepo(path.join(box.root, "private"), box.env);
  const client = makeRepo(path.join(box.root, "client"), box.env, { ".phd.json": JSON.stringify({ project: "p_x", url: "https://other.example.com" }) });
  for (const projectDir of [secret, client]) {
    fake.reset(); fake.prompts.length = 0;
    const { file } = writeTranscript(box.claudeDir, { cwd: projectDir, count: 4 }), began = { transcript_path: file };
    const seen = async (event, extra) => { const r = await hook(event, { ...began, ...extra }, { projectDir }); assert.deepEqual([r.code, r.stderr], [0, ""], event); return r.stdout; };
    // the rules of the folder where the shell stands reach Claude, and what is typed there is a request to that project
    assert.match(await seen("UserPromptSubmit", { prompt: "count the till" }), /additionalContext/);
    assert.deepEqual(fake.prompts.map((p) => [p.projectId, p.prompt]), [["p_shop", "count the till"]]);
    assert.equal(await seen("PreCompact", { trigger: "auto" }), "");
    assert.equal(await seen("PostToolUse", TOOL), "");
    for (const [event, kind] of [["Stop", "stop"], ["SessionEnd", "end"]]) {
      await seen(event, { reason: "exit" });
      assert.deepEqual((await workerDone(kind)).did.filter((d) => d.startsWith("sync")), [], event);      // its state of Git and its pages go up as before
    }
    assert.deepEqual([fake.sessions.size, Object.keys(readState(box.env).sessions)], [0, []], "nothing of it is sent, and nothing waits to be sent");
  }
  // started in the linked folder it is this project's, wherever the shell stands by now
  await hook("Stop", {}, { cwd: secret });
  assert.ok((await workerDone("stop")).did.some((d) => d.startsWith("sync:ok")));
  assert.equal(fake.sessions.get(SESSION_A).projectId, "p_shop");
});

test("the person reads once a day that such a conversation is not saved, and which command changes it (#card1797)", async () => {
  const NOT_SAVED = "PhD Engineer: this conversation is not saved in the dashboard, because Claude was started in";
  const product = path.join(box.root, "My product"), service = makeRepo(path.join(product, "website"), box.env, { ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  const notes = path.join(box.root, "notes"), client = makeRepo(path.join(box.root, "client"), box.env, { ".phd.json": JSON.stringify({ project: "p_x", url: "https://other.example.com" }) });
  writeTree(notes, { "ideas.md": "# Ideas\n" });
  const line = async (event, projectDir, cwd = service, extra = {}) => { const r = await hook(event, { prompt: "count the till", ...extra }, { projectDir, cwd }); assert.deepEqual([r.code, r.stderr], [0, ""]); return JSON.parse(r.stdout); };
  const nextDay = () => updateState((s) => { for (const p of Object.values(s.projects)) delete p.unsavedAt; }, box.env);
  for (const [began, says] of [
    [product, ` ${product}, which has no project. To give that folder one, run phd link --all in it. It shows what it would do first.`],
    [notes, ` ${notes}, which has no project. To give that folder one, run phd link in it.`],
    [client, ` ${client}, which belongs to another dashboard.`],
    [box.env.HOME, " your home folder. Start it in the folder of a project, and it is saved."],
    [path.join(box.root, "old name"), ` ${path.join(box.root, "old name")}, which is not there any more.`],
  ]) {
    nextDay();
    const first = await line("UserPromptSubmit", began);
    assert.deepEqual([first.systemMessage, /Read the card before you start/.test(first.hookSpecificOutput.additionalContext)], [NOT_SAVED + says, true], began);
    assert.deepEqual(Object.keys(await line("UserPromptSubmit", began)), ["hookSpecificOutput"], "said today");
    // a conversation that was compacted has its brief again, and the line with it
    nextDay();
    assert.equal((await line("SessionStart", began, service, { source: "compact" })).systemMessage, NOT_SAVED + says);
  }
  // on a full disk the line is lost, and nothing else
  nextDay();
  chmodSync(box.configDir, 0o500);
  try { assert.deepEqual(Object.keys(await line("UserPromptSubmit", product)), ["hookSpecificOutput"]); } finally { chmodSync(box.configDir, 0o700); }
  // started in a linked folder, nothing is said
  for (const cwd of [service, notes]) assert.deepEqual(Object.keys(await line("UserPromptSubmit", service, cwd)), ["hookSpecificOutput"]);

  // the folder gets its project while the conversation runs: then all of it is saved there
  const { file } = writeTranscript(box.claudeDir, { cwd: product, count: 4 });
  fake.projects.push({ id: "p_product", ref: "proj2", name: "My product", framework: null, frappeApp: null, repoUrl: null });
  writeFileSync(path.join(product, ".phd.json"), JSON.stringify({ project: "p_product", url: fake.url }));
  git(product, box.env, "init", "-q", "-b", "main");
  assert.deepEqual(Object.keys(await line("UserPromptSubmit", product)), ["hookSpecificOutput"]);
  await hook("Stop", { transcript_path: file }, { projectDir: product, cwd: service });
  assert.ok((await workerDone("stop")).did.some((d) => d.startsWith("sync:ok")));
  assert.equal(fake.sessions.get(SESSION_A).projectId, "p_product");
  fake.projects.pop();
});

test("a repo whose .phd.json names ANOTHER dashboard gets nothing — the token is not sent there", async () => {
  const other = await startFakeDashboard();
  try {
    writeFileSync(path.join(repo, ".phd.json"), JSON.stringify({ project: "p_shop", url: other.url }));
    for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"]) {
      const r = await hook(event, { source: "startup", prompt: "x" });
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
    }
    assert.equal(other.requests.length, 0);
    assert.equal(fake.requests.length, 0);
  } finally { await other.close(); }
});

test("server down: every event exits 0 inside the budget with nothing on stdout or stderr", async () => {
  fake.down = true;   // accepts the connection and never answers
  for (const [event, extra] of [["SessionStart", { source: "compact" }], ["UserPromptSubmit", { prompt: "hi" }], ["PostToolUse", TOOL], ["PreCompact", {}], ["Stop", {}], ["SessionEnd", {}]]) {
    const r = await hook(event, extra, { env: { PHD_HOOK_BUDGET_MS: "1200" } });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], event);
    assert.ok(r.ms < 2500, `${event} gave up in time (${r.ms} ms)`);
  }
  fake.down = false;
  // connection refused (nothing listening) is just as quiet
  saveConfig({ url: "http://127.0.0.1:9" }, box.env);
  const r = await hook("SessionStart", { source: "startup" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
});

test("a Git that does not answer costs Claude neither the rules nor the digest", async () => {
  // As on a disk in the network, or on a computer that has too much to do. The worker (PHD_HOOK_PAYLOAD) has time and gets the real one.
  const bin = path.join(box.root, "slow"), real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);
  writeTree(bin, { git: `#!/bin/sh\n[ -n "$PHD_HOOK_PAYLOAD" ] || exec sleep 8\nexec "${real}" "$@"\n` });
  chmodSync(path.join(bin, "git"), 0o755);
  const slow = { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } };
  const start = await hook("SessionStart", { source: "startup" }, slow);
  assert.match(start.stdout, /1\. Read the card before you start\./);
  assert.ok(start.ms < 5000, `the notes about this disk get the time that is left, and no more (${start.ms} ms)`);
  fake.feedback.push("The total still ignores the discount.");
  const prompt = await hook("UserPromptSubmit", { prompt: "Fix the total" }, slow);
  assert.match(prompt.stdout, /The total still ignores the discount\./);
  assert.deepEqual(fake.prompts.map((p) => p.prompt), ["Fix the total"]);
});

test("a 401, a 500, garbage on stdin, an unknown event, not signed in: still exit 0 and silent; PHD_DEBUG=1 explains without the token", async () => {
  fake.failNext.push({ match: /briefing/, status: 500, body: { error: "boom" }, times: 1 });
  assert.deepEqual(await hook("SessionStart", { source: "startup" }).then((r) => [r.code, r.stdout, r.stderr]), [0, "", ""]);
  saveConfig({ token: "phd_dev_WRONGwrongWRONGwrong00000000" }, box.env);
  assert.deepEqual(await hook("UserPromptSubmit", { prompt: "x" }).then((r) => [r.code, r.stdout, r.stderr]), [0, "", ""]);
  const dbg = await hook("UserPromptSubmit", { prompt: "x" }, { env: { PHD_DEBUG: "1" } });
  assert.equal(dbg.code, 0);
  assert.equal(dbg.stdout, "");
  assert.match(dbg.stderr, /401/);
  assert.ok(!dbg.stderr.includes("WRONGwrong"), "the token is never printed, even in debug output");

  const garbage = await runCli(["hook", "SessionStart"], { env: box.env, cwd: repo, input: "{not json" });
  assert.deepEqual([garbage.code, garbage.stderr], [0, ""]);
  assert.deepEqual(await hook("Notification", {}).then((r) => [r.code, r.stdout, r.stderr]), [0, "", ""]);
  saveConfig({ token: null }, box.env);
  assert.deepEqual(await hook("SessionStart", { source: "startup" }).then((r) => [r.code, r.stdout, r.stderr]), [0, "", ""]);
});

test("plugin + `phd setup` together: the unmarked (plugin) hook stands down, the marked one runs — one brief, one logged prompt", async () => {
  installHooks(box.env, { cli: "/anywhere/cli.mjs" });
  const input = JSON.stringify({ session_id: SESSION_A, transcript_path: transcript.file, cwd: repo, hook_event_name: "UserPromptSubmit", prompt: "once only" });
  const env = { ...box.env, CLAUDE_PROJECT_DIR: repo };
  const plugin = await runCli(["hook", "UserPromptSubmit"], { env, cwd: repo, input });
  assert.deepEqual([plugin.code, plugin.stdout, plugin.stderr], [0, "", ""]);
  const managed = await runCli(["hook", "UserPromptSubmit", "--phd-managed"], { env, cwd: repo, input });
  assert.equal(JSON.parse(managed.stdout).hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.equal(fake.prompts.length, 1);
});
