/**
 * One person, two computers, one Claude Code session — the whole path with the real CLI on both
 * sides and a fake dashboard between them:
 *
 *   computer A   a turn is running → PostToolUse uploads it so far → Stop uploads the rest
 *   computer B   `phd pull` brings the session over → it goes on there → PostToolUse uploads
 *                only what B added, at the offset where A stopped
 *   computer A   goes on WITHOUT pulling → its upload is refused, nothing on the dashboard changes,
 *                and A is told how to put it right. Both ways it is told work
 *
 * Each computer is its own sandbox (its own home, config folder, Claude Code folder and device
 * token); the only thing they share is the dashboard — which is what "from any computer" means.
 * The pieces are tested one by one elsewhere (sync.test.mjs, pull.test.mjs, hooks.test.mjs).
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { LIVE_GAP_MS } from "../lib/liveTick.mjs";
import { readState } from "../lib/state.mjs";
import { cleanup, makeRepo, runCli, sandbox, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { appendLines, SESSION_A, transcriptPath, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE_A = "dev_aaaaaaaaaaaaaaaaaaaaaaaa";
const DEVICE_B = "dev_bbbbbbbbbbbbbbbbbbbbbbbb";
/** The second computer signed in on its own: another device token of the same person. */
const TOKEN_B = ["phd", "dev", "SECONDcomputer0123456789abcdefAB"].join("_");
const TOOL = { tool_name: "Edit", tool_input: { file_path: "src/cart.ts" }, tool_response: { ok: true }, tool_use_id: "toolu_test_0002" };
/** Stands for what must never leave a computer: Claude Code's own sign-in file sits beside the transcripts. */
const PRIVATE = ["never", "upload", "this", "0123456789"].join("-");
const bytes = (s) => Buffer.byteLength(s);
let fake;

before(async () => { fake = await startFakeDashboard(); fake.tokens.add(TOKEN_B); });
after(async () => { await fake.close(); cleanup(); });

function computer(deviceId, deviceName, token) {
  const box = sandbox();
  saveConfig({ url: fake.url, token, deviceId, deviceName }, box.env);
  const repo = makeRepo(path.join(box.root, deviceName, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  writeFileSync(path.join(box.claudeDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: PRIVATE } }));
  const file = transcriptPath(box.claudeDir, repo);
  return {
    box, repo, file,
    hook: (event, extra = {}) => runCli(["hook", event], {
      env: { ...box.env, CLAUDE_PROJECT_DIR: repo }, cwd: repo,
      input: JSON.stringify({ session_id: SESSION_A, transcript_path: file, cwd: repo, hook_event_name: event, ...extra }),
    }),
    /** The next background run of `kind` after the one that finished at `after`. */
    worker: (kind, after = null) => until(() => { const w = readState(box.env).lastWorker; return w && w.kind === kind && w.at !== after ? w : null; }),
    /** The gap between two mid-turn uploads has passed on this computer. */
    gapPassed: () => { const t = (Date.now() - LIVE_GAP_MS - 1000) / 1000; utimesSync(path.join(box.configDir, "live", `s-${SESSION_A}`), t, t); },
  };
}

test("a session started on one computer goes on at another: live during the turn, each computer sends only its own lines, and a computer that fell behind changes nothing", async () => {
  const stored = () => fake.sessions.get(SESSION_A);
  const uploads = () => fake.calls("/api/claude/sync", "POST");

  // ── computer A: a turn is running ──
  const a = computer(DEVICE_A, "desktop", TEST_TOKEN);
  const start = writeTranscript(a.box.claudeDir, { cwd: a.repo, count: 4 });
  assert.equal(start.file, a.file);
  let r = await a.hook("PostToolUse", TOOL);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  let w = await a.worker("live");
  assert.equal(w.ok, true, w.error);
  assert.equal(stored().raw, start.text, "the dashboard has the turn so far, while it is still running");
  assert.equal(stored().deviceId, DEVICE_A);
  assert.equal(stored().status, "active");

  // …the turn ends
  const restOfTurn = appendLines(a.file, { count: 2, from: 10, cwd: a.repo });
  await a.hook("Stop", { stop_hook_active: false });
  w = await a.worker("stop");
  assert.equal(w.ok, true, w.error);
  assert.equal(stored().raw, start.text + restOfTurn);
  const fromA = start.text + restOfTurn;

  // ── computer B: the same person, another machine, the same project in another folder ──
  const b = computer(DEVICE_B, "laptop", TOKEN_B);
  fake.devices.set(DEVICE_B, { id: DEVICE_B, name: "laptop", paths: {}, token: TOKEN_B });      // `phd login` on B did this
  r = await runCli(["pull"], { env: b.box.env, cwd: b.repo });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ session pulled/);
  assert.equal(readFileSync(b.file, "utf8"), fromA, "B holds, byte for byte, what A sent");

  // …the session goes on at B (claude --resume), and a tool call there uploads what B added
  const onB = appendLines(b.file, { count: 3, from: 20, cwd: b.repo });
  const before = uploads().length;
  r = await b.hook("PostToolUse", TOOL);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  w = await b.worker("live");
  assert.equal(w.ok, true, w.error);
  assert.equal(stored().raw, fromA + onB, "one transcript: A's lines, then B's");
  const sent = uploads().slice(before);
  assert.deepEqual(sent.map((q) => [q.body.deviceId, q.body.offset, q.body.chunk, q.auth, q.status]), [[DEVICE_B, bytes(fromA), onB, `Bearer ${TOKEN_B}`, 200]], "B sent its own lines only, at the offset where A stopped, with its own token");
  assert.equal(stored().deviceId, DEVICE_B);

  // ── computer A goes on without pulling first ──
  appendLines(a.file, { count: 1, from: 3000, cwd: a.repo });      // not as long as B's line, as with real ones
  a.gapPassed();
  const last = readState(a.box.env).lastWorker.at;
  r = await a.hook("PostToolUse", TOOL);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], "Claude Code on A is not disturbed");
  w = await a.worker("live", last);
  assert.equal(stored().raw, fromA + onB, "the dashboard's copy is untouched: A's piece was refused at the offset check");
  assert.ok(w.did.includes("sync:diverged:0"), w.did.join(", "));
  assert.equal(readState(a.box.env).sessions[SESSION_A].diverged.expected, bytes(fromA + onB));
  r = await runCli(["status"], { env: a.box.env, cwd: a.repo });
  assert.match(r.stdout, /diverged from the dashboard's copy — phd sync --session /, "and A says what happened and what to do");

  // ── what A is told works, word by word (#card1575). First: keep what is on A ──
  const from = (box, line) => runCli(line.split(" ").slice(1), { env: box.box.env, cwd: box.repo });
  r = await from(a, /phd sync --session \S+/.exec(r.stdout)[0]);
  assert.equal(r.code, 1);
  assert.ok(r.stdout.includes(`${fake.url}/sessions/${SESSION_A} `), r.stdout);
  assert.match(r.stdout, /More options → Delete session/, "the names of the buttons on that page");
  const firstWay = (text) => /to keep (this computer|the dashboard)'s:/.exec(text)[1];
  assert.equal(firstWay(r.stdout), "the dashboard", "its copy is the longer one, so the way that keeps it comes first (#card1717)");
  assert.equal(fake.requests.filter((q) => q.method === "DELETE").length, 0, "phd cannot delete it, so it does not try");
  const [again, take] = [/then {2}(phd sync --session \S+)/, /(phd pull \S+ --force)/].map((w) => w.exec(r.stdout)[1]);
  fake.sessions.delete(SESSION_A);                                                                  // the person, on that page
  r = await from(a, again);
  assert.deepEqual([r.code, stored().raw], [0, readFileSync(a.file, "utf8")], r.stdout);
  assert.match((await runCli(["status"], { env: a.box.env, cwd: a.repo })).stdout, /1 fully uploaded · last upload \S+ ago\n(?! {6})/, "and nothing is left to say about it");

  // …and now B's file is the one that differs. The other way: keep what the dashboard has
  appendLines(b.file, { count: 1, from: 40, cwd: b.repo });
  const mine = readFileSync(b.file, "utf8");
  r = await from(b, again);
  assert.deepEqual([r.code, firstWay(r.stdout)], [1, "this computer"], "and here this computer has the longer one");
  r = await from(b, take);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(b.file, "utf8"), stored().raw);
  assert.ok(readdirSync(path.dirname(b.file)).some((f) => f.includes(".bak-") && readFileSync(path.join(path.dirname(b.file), f), "utf8") === mine), "B's own lines are kept beside it");
  assert.equal((await from(b, again)).code, 0);

  // nothing but transcripts, the memory-files report and the git snapshot left either computer
  assert.ok(fake.claudeFiles.has(DEVICE_A), "the report on the .claude folder did run, so the next line means something");
  const everything = fake.requests.map((q) => JSON.stringify(q.body ?? "") + JSON.stringify(q.query ?? "")).join("\n");
  assert.ok(!everything.includes(PRIVATE), "Claude Code's sign-in file is never part of what is synced");
});
