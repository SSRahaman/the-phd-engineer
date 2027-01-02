/**
 * `phd sessions`: the conversations of this computer, their names and stars, and opening one (#card2193, #card2194, #card2195).
 *
 * `claude` is a stand-in here. It writes down the folder and the words it was started with, and ends with the code 7.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { localSessions } from "../lib/localSessions.mjs";
import { MAX_NAME, readMarks, setMark } from "../lib/marks.mjs";
import { encodeCwd } from "../lib/sessions.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, makeRepo, runCli, sandbox, talkToCli, tempDir, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { appendLines, line, SESSION_A, SESSION_B, writeTranscript } from "./helpers/transcripts.mjs";

const SESSION_C = "7c000000-2222-4222-8222-222222222222";
const DEVICE = { a: "dev_aaaaaaaaaaaaaaaaaaaaaaaa", b: "dev_bbbbbbbbbbbbbbbbbbbbbbbb" }, TOKEN_B = ["phd", "dev", "SECONDcomputer0123456789abcdefAB"].join("_");
const LINK = (project = "p_shop") => ({ "README.md": "# shop\n", ".phd.json": JSON.stringify({ project, url: fake.url }) });
let fake;
before(async () => { fake = await startFakeDashboard(); fake.tokens.add(TOKEN_B); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => { fake.reset(); fake.sessions.clear(); fake.devices.clear(); fake.failNext.length = 0; fake.before.clear(); fake.down = false; });

/** One computer with the stand-in for Claude on its PATH. */
function computer(which = "a", { signedIn = true } = {}) {
  const box = sandbox(), bin = path.join(box.root, "bin"), started = path.join(box.root, "started.json");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "claude"), `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(started)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) })); console.log("CLAUDE RUNS"); process.exit(7);\n`);
  chmodSync(path.join(bin, "claude"), 0o755);
  const env = { ...box.env, PATH: bin + path.delimiter + box.env.PATH };
  if (signedIn) {
    saveConfig({ url: fake.url, token: which === "a" ? TEST_TOKEN : TOKEN_B, deviceId: DEVICE[which], deviceName: `${which}-mac` }, env);
    fake.devices.set(DEVICE[which], { id: DEVICE[which], name: `${which}-mac`, paths: {}, token: which === "a" ? TEST_TOKEN : TOKEN_B });
  }
  const at = (...rel) => path.join(box.root, ...rel), cwd = tempDir();
  return {
    ...box, env, at, cwd,
    /** A conversation in `folder`, `hoursAgo` old. `named`: as `/rename` writes it. */
    talk(folder, sessionId, { hoursAgo = 1, named, ...rest } = {}) {
      mkdirSync(folder, { recursive: true });
      const { file } = writeTranscript(box.claudeDir, { cwd: folder, sessionId, ...rest });
      if (named) appendFileSync(file, JSON.stringify({ type: "custom-title", customTitle: named, sessionId }) + "\n");
      const t = Date.now() / 1000 - hoursAgo * 3600;
      utimesSync(file, t, t);
      return file;
    },
    phd: (args, o = {}) => runCli(args, { env, cwd, ...o }),
    say: (args, answers, o = {}) => talkToCli(args, { env, cwd, answers, ...o }),
    started: () => { const s = existsSync(started) ? JSON.parse(readFileSync(started, "utf8")) : null; rmSync(started, { force: true }); return s; },
    marks: () => readMarks(env),
  };
}
const ids = (text) => [...text.matchAll(/^ {7}([0-9a-f-]{36})$/gm)].map((m) => m[1]);

test("without a sign-in: every conversation of the computer with its folder and id, the newest first, and no request", async () => {
  const c = computer("a", { signedIn: false });
  c.talk(path.join(c.home, "Sites", "my-website"), SESSION_A, { hoursAgo: 5, named: "Contact button review" });
  c.talk(c.at("elsewhere"), SESSION_B, { hoursAgo: 1, text: "Please look at the price table" });
  c.talk(c.at("elsewhere"), SESSION_C, { hoursAgo: 2, entrypoint: "x" });
  // one of `claude -p`, and a file without any message: Claude Code opens neither from its own list
  const script = "9d000000-3333-4333-8333-333333333333", bare = "9e000000-4444-4444-8444-444444444444";
  const file = c.talk(c.at("elsewhere"), script);
  writeFileSync(file, readFileSync(file, "utf8").replaceAll('"type":"user"', '"entrypoint":"sdk-cli","type":"user"'));
  writeFileSync(file.replace(script, bare), JSON.stringify({ type: "mode", mode: "default", sessionId: bare }) + "\n");

  const r = await c.phd(["sessions"]);
  assert.deepEqual([r.code, r.stderr], [0, ""]);
  assert.deepEqual(ids(r.stdout), [SESSION_B, SESSION_C, SESSION_A]);
  assert.match(r.stdout, / 1 {2}Please look at the price table\n/);
  assert.match(r.stdout, / 3 {2}Contact button review\n {7}~\/Sites\/my-website · 5 h ago · 2\.\d KB\n/);
  assert.doesNotMatch(r.stdout, /saved/, "nobody is signed in, so nothing is said about the dashboard");
  assert.deepEqual(ids((await c.phd(["sessions", "--all"])).stdout), [script, SESSION_B, SESSION_C, SESSION_A]);
  assert.match((await c.phd(["sessions", "answer"])).stdout, /No conversation fits "answer"\.\n {2}One of claude -p is not shown\. To see it: phd sessions --all/);
  assert.deepEqual(ids((await c.phd(["sessions", "MY-web"])).stdout), [SESSION_A], "a word finds the folder too");
  assert.deepEqual(ids((await c.phd(["sessions", "--here"], { cwd: c.at("elsewhere") })).stdout), [SESSION_B, SESSION_C]);
  assert.match((await c.phd(["sessions", "nothing", "like", "it"])).stdout, /No conversation fits "nothing like it"/);
  await c.phd(["sessions", "star", script]);
  assert.deepEqual(ids((await c.phd(["sessions"])).stdout), [script, SESSION_B, SESSION_C, SESSION_A], "somebody marked it, so somebody looks for it");
  assert.equal(fake.requests.length, 0);
});

test("a name and an id are only text: signs that change a terminal never reach it", async () => {
  const c = computer("a", { signedIn: false });
  c.talk(c.at("x"), SESSION_A, { named: "red\u001b[31m and \u202etxt.exe" });
  const { stdout } = await c.phd(["sessions"]);
  assert.match(stdout, /red\[31m and txt\.exe/);
  assert.doesNotMatch(stdout, /[\u001b\u202e]/);
});

test("the secret beside an open conversation is never opened, and one whose window is gone is not open", async () => {
  const c = computer("a", { signedIn: false }), dir = path.join(c.claudeDir, "sessions");
  c.talk(c.at("x"), SESSION_A); c.talk(c.at("x"), SESSION_B, { hoursAgo: 2 });
  mkdirSync(dir);
  writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION_A }));
  writeFileSync(path.join(dir, "4194000.json"), JSON.stringify({ sessionId: SESSION_B }));
  const key = path.join(dir, `${process.pid}.abc.key`);
  writeFileSync(key, "secret", { mode: 0o000 });      // reading it would fail loudly
  assert.deepEqual(localSessions(c.env).map((s) => [s.id, s.open]), [[SESSION_A, true], [SESSION_B, false]]);

  const r = await c.phd(["sessions", "open", SESSION_A, "--", "-p", "hello"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is open in another window of this computer[\s\S]*phd sessions open 0a1b2c3d --fork/);
  assert.equal(c.started(), null);
  assert.equal((await c.phd(["sessions", "open", SESSION_A, "--fork", "--", "-p", "hello"])).code, 7);
  assert.deepEqual(c.started().args, ["--resume", SESSION_A, "--fork-session", "-p", "hello"]);
});

test("a number opens the conversation in its own folder, and Claude gets the name that a person gave", async () => {
  const c = computer("a", { signedIn: false }), site = path.join(c.home, "My website");
  c.talk(site, SESSION_A, { hoursAgo: 3, named: "Old name" });
  c.talk(c.at("x"), SESSION_B);
  let r = await c.say(["sessions"], ["2"]);
  assert.match(r.stdout, /A number to open, a word to search, or Return to leave: /);
  assert.match(r.stdout, /Opening Old name in ~\/My website\nCLAUDE RUNS/);
  assert.equal(r.code, 7, "the exit code of Claude");
  assert.deepEqual(c.started(), { cwd: site, args: ["--resume", SESSION_A] });

  assert.match((await c.phd(["sessions", "name", "old name", "Contact $(whoami) 'button'"])).stdout, /0a1b2c3d is called Contact \$\(whoami\) 'button' now/);
  r = await c.say(["sessions"], ["contact", "1"]);
  assert.deepEqual(c.started(), { cwd: site, args: ["--resume", SESSION_A, "--name=Contact $(whoami) 'button'"] }, "as one word, and through no shell");

  // a name that somebody wrote in the dashboard is a name, and never an option of Claude
  setMark(c.env, SESSION_A, { name: "--dangerously-skip-permissions\u001b[2J\u0000" });
  await c.say(["sessions", "open", SESSION_A], []);
  assert.deepEqual(c.started().args, ["--resume", SESSION_A, "--name=--dangerously-skip-permissions[2J"]);
  setMark(c.env, SESSION_A, { name: "Contact $(whoami) 'button'" });

  // Return leaves, and so does Ctrl+C
  assert.deepEqual([(await c.say(["sessions"], [""])).code, c.started()], [0, null]);
  const stop = await c.say(["sessions"], ["\x03"]);
  assert.deepEqual([stop.code, stop.stderr, c.started()], [130, "\n  ○ Nothing was opened.\n\n", null]);

  // without a terminal the person, or Claude, gets the command
  r = await c.phd(["sessions", "open", "contact"]);
  assert.match(r.stdout, /cd "[^"]*My website" && claude --resume 0a1b2c3d-1111-4222-8333-444455556666 '--name=Contact \$\(whoami\) '\\''button'\\'''/);
  assert.equal(c.started(), null);
});

test("without a name the latest one is opened. What stands behind -- is for Claude, and stays as it was typed", async () => {
  const c = computer("a", { signedIn: false });
  c.talk(c.at("x"), SESSION_A, { hoursAgo: 9 }); c.talk(c.at("y"), SESSION_B, { hoursAgo: 1 });
  const r = await c.phd(["sessions", "open", "--", "-p", "--fork", "two words"]);
  assert.deepEqual([r.code, r.stdout], [7, "CLAUDE RUNS\n"], "nothing but the answer of Claude: a script reads it");
  assert.deepEqual(c.started(), { cwd: c.at("y"), args: ["--resume", SESSION_B, "-p", "--fork", "two words"] });
  assert.match((await c.phd(["sessions", "--", "-p", "x"])).stderr, /only phd sessions open starts it/);
  assert.match((await c.phd(["sessions", "open", "--forc"])).stderr, /unknown option --forc/);
});

test("several that fit are named, and none is opened. The beginning of an id is enough, and a whole name goes before a part of one", async () => {
  const c = computer("a", { signedIn: false });
  c.talk(c.at("x"), SESSION_A, { named: "Contact" }); c.talk(c.at("x"), SESSION_B, { named: "Contact button", hoursAgo: 2 });
  let r = await c.phd(["sessions", "open", "0a1b2c3d", "--", "-p", "x"]);
  assert.match(r.stderr, new RegExp(`fits 2 conversations:\\n\\s+${SESSION_A} {2}Contact\\n\\s+${SESSION_B} {2}Contact button\\n`));
  assert.equal(c.started(), null);
  await c.phd(["sessions", "open", "0a1b2c3d-aaaa", "--", "-p", "x"]);
  assert.equal(c.started().args[1], SESSION_B);
  await c.phd(["sessions", "open", "CONTACT", "--", "-p", "x"]);
  assert.equal(c.started().args[1], SESSION_A);
  r = await c.phd(["sessions", "open", "unheard", "of"]);
  assert.match(r.stderr, /No conversation on this computer fits "unheard of"[\s\S]*phd login/);
});

test("a folder that is gone stops it, and --here is the way a person chooses another one", async () => {
  const c = computer("a", { signedIn: false }), old = c.at("old"), now = c.at("new");
  c.talk(old, SESSION_A);
  renameSync(old, now);
  const r = await c.phd(["sessions", "open", SESSION_A, "--", "-p", "x"]);
  assert.match(r.stderr, /is not there any more: .*old[\s\S]*phd sessions open 0a1b2c3d --here[\s\S]*belongs to that folder, and to its project/);
  assert.equal(c.started(), null);
  assert.match((await c.phd(["sessions"])).stdout, /not there any more/);
  await c.phd(["sessions", "open", SESSION_A, "--here", "--", "-p", "x"], { cwd: now });
  assert.equal(c.started().cwd, now);
});

test("a name and a star stay on the computer, whole or not at all, and outlive state.json", async () => {
  const c = computer("a", { signedIn: false });
  const file = c.talk(c.at("x"), SESSION_A, { text: "first words" }), was = readFileSync(file);
  c.talk(c.at("x"), SESSION_B, { hoursAgo: 0 });
  assert.match((await c.phd(["sessions", "star", SESSION_A])).stdout, /★ first words has a star now\n$/);
  assert.match((await c.phd(["sessions", "name", SESSION_A, "Mine"])).stdout, /is called Mine now\n$/);
  rmSync(path.join(c.configDir, "state.json"), { force: true });
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}★ Mine\n/, "one with a star comes first, though another is newer");
  assert.deepEqual(ids((await c.phd(["sessions", "--starred"])).stdout), [SESSION_A]);
  assert.match((await c.phd(["sessions", "name", "mine", "x".repeat(MAX_NAME + 1)])).stderr, /has 121 characters, and at most 120 fit\. Nothing was changed/);
  assert.match((await c.phd(["sessions", "name", "mine", "two", "words"])).stderr, /needs quotes/);
  assert.match((await c.phd(["sessions", "name", "mine"])).stderr, /Which name should it get/);
  assert.equal(c.marks()[SESSION_A].name, "Mine");
  assert.match((await c.phd(["sessions", "name", "mine", ""])).stdout, /The name is gone\. It shows as first words/);
  await c.phd(["sessions", "unstar", SESSION_A]);
  assert.deepEqual(c.marks(), {}, "nothing is kept for one that nobody marked");
  assert.deepEqual(readFileSync(file), was, "phd writes nothing into a conversation");
});

test("the name from /rename counts when it came after the one that phd has", async () => {
  const c = computer("a", { signedIn: false }), file = c.talk(c.at("x"), SESSION_A, { named: "From before" });
  const rename = (name) => appendFileSync(file, JSON.stringify({ type: "custom-title", customTitle: name, sessionId: SESSION_A }) + "\n");
  await c.phd(["sessions", "name", SESSION_A, "From phd"]);
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}From phd\n/);
  rename("From phd");      // what Claude Code writes when phd opens it
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}From phd\n/);
  rename("From Claude, later");
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}From Claude, later\n/);
  assert.equal(c.marks()[SESSION_A].name, "From Claude, later");
});

test("a name given before the dashboard has the conversation goes along with it. Without one there is no request", async () => {
  const c = computer(), shop = makeRepo(c.at("shop"), c.env, LINK());
  c.talk(shop, SESSION_A); c.talk(shop, SESSION_B, { hoursAgo: 2 });
  assert.match((await c.phd(["sessions", "name", SESSION_A, "Contact button"])).stdout, /The dashboard gets it together with the conversation/);
  await c.phd(["sessions", "star", SESSION_A]);
  assert.equal(fake.requests.length, 0);
  assert.match((await c.phd(["sessions"])).stdout, /Contact button\n.* · not saved yet\n/);

  const r = await c.phd(["sessions", "send", "contact"]);
  assert.match(r.stdout, new RegExp(`It is in the dashboard: {2}${fake.url}/sessions/${SESSION_A}\\n.*phd sessions open 0a1b2c3d`));
  assert.equal(r.code, 0);
  assert.deepEqual([fake.sessions.get(SESSION_A).name, fake.sessions.get(SESSION_A).starred, fake.sessions.has(SESSION_B)], ["Contact button", true, false]);
  assert.equal(c.marks()[SESSION_A].send, undefined);

  fake.reset();
  await c.phd(["sync", "--no-files"], { cwd: shop });
  assert.deepEqual(fake.requests.filter((q) => q.path.startsWith("/api/claude/sessions")), [], "nothing waits, so nobody asks");
  // a hook sends it as well
  const hook = (event) => c.phd(["hook", event], { env: { ...c.env, CLAUDE_PROJECT_DIR: shop }, cwd: shop, input: JSON.stringify({ session_id: SESSION_B, transcript_path: path.join(c.claudeDir, "projects", encodeCwd(shop), `${SESSION_B}.jsonl`), cwd: shop, hook_event_name: event }) });
  setMark(c.env, SESSION_B, { name: "Waits for a hook" });
  await hook("Stop");
  await until(() => fake.sessions.get(SESSION_B)?.name === "Waits for a hook");
});

test("without a connection a name waits, and the newer one of both sides wins, for the name and the star by itself", async () => {
  const c = computer(), shop = makeRepo(c.at("shop"), c.env, LINK());
  c.talk(shop, SESSION_A);
  await c.phd(["sessions", "send", SESSION_A]);
  const there = fake.sessions.get(SESSION_A);
  Object.assign(there, { name: "From the dashboard", markedAt: new Date().toISOString() });
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}From the dashboard\n.* · saved\n/);

  fake.failNext.push({ match: /claude\/sessions/, status: 503, body: { error: "asleep" }, times: 9 });
  assert.match((await c.phd(["sessions", "name", SESSION_A, "From here"])).stdout, /is called From here now\n.*The dashboard gets it later/);
  const shown = (await c.phd(["sessions"])).stdout;
  assert.match(shown, / 1 {2}From here\n/);
  assert.match(shown, /Names and stars can be older than in the dashboard/);
  fake.failNext.length = 0;
  // somebody gave it a star there meanwhile: both stay
  Object.assign(there, { starred: true, markedAt: new Date(Date.now() + 1000).toISOString() });
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}★ From here\n/);
  assert.deepEqual([there.name, there.starred], ["From here", true]);

  // the same name changed on both sides: the later one
  setMark(c.env, SESSION_A, { name: "Earlier, here" });
  Object.assign(there, { name: "Later, there", markedAt: new Date(Date.now() + 5000).toISOString() });
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}★ Later, there\n/);
  assert.equal(there.name, "Later, there");
});

test("the dashboard is asked for the conversations that it has, never for all. An older one answers with a list, and that is enough", async () => {
  const c = computer(), shop = makeRepo(c.at("shop"), c.env, LINK());
  c.talk(shop, SESSION_A); c.talk(c.at("private"), SESSION_B, { hoursAgo: 2 });
  const quiet = (await c.phd(["sessions"])).stdout;
  assert.match(quiet, /private · 2 h ago · .* · not saved: its folder has no project/);
  assert.equal(fake.requests.length, 0, "it has none of them");
  await c.phd(["sessions", "send", SESSION_A]);
  fake.reset();
  await c.phd(["sessions"]);
  assert.deepEqual(fake.requests.map((q) => [q.method, q.path, q.query.ids]), [["GET", "/api/claude/sessions", SESSION_A]]);
  fake.before.add("ids");
  fake.sessions.get(SESSION_A).starred = true;
  assert.match((await c.phd(["sessions"])).stdout, / 1 {2}★ /);
});

test("a folder without a project: its conversation is not sent, and the answer says what to do", async () => {
  const c = computer();
  c.talk(c.at("private"), SESSION_A);
  const r = await c.phd(["sessions", "send", SESSION_A]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not linked to a project of this dashboard, so nothing was sent\. If it belongs here, run phd link in that folder first/);
  assert.equal(fake.sessions.size, 0);
  assert.equal(fake.calls("/api/claude/sync", "POST").length, 0);
});

test("two computers: sent from A, opened at B by its name from any folder, and A has the lines of B when it goes on", async () => {
  const a = computer("a"), b = computer("b");
  const shopA = makeRepo(a.at("shop"), a.env, LINK()), shopB = makeRepo(b.at("work", "the-shop"), b.env, LINK());
  const file = a.talk(shopA, SESSION_A);
  await a.phd(["sessions", "name", SESSION_A, "Contact button"]);
  await a.phd(["sessions", "send", "contact"]);

  // B knows its folder of that project, as after `phd link` or the first Claude session there
  let r = await b.phd(["sessions", "open", "contact button", "--", "-p", "x"]);
  assert.match(r.stderr, /belongs to Shop #proj1, and no folder on this computer is linked to that project[\s\S]*phd link/);
  updateState((s) => { s.links = { [shopB]: { projectId: "p_shop", url: fake.url } }; }, b.env);
  r = await b.phd(["sessions", "--cloud"]);
  assert.match(r.stdout, /in the dashboard, from all your computers\n\n\s+1 {2}Contact button\n.* · a-mac · /);
  r = await b.say(["sessions", "--cloud"], ["1"]);
  assert.match(r.stdout, /✓ Brought here: Contact button {2}from a-mac[\s\S]*The files of the project come with Git[\s\S]*CLAUDE RUNS/);
  assert.deepEqual(b.started(), { cwd: shopB, args: ["--resume", SESSION_A, "--name=Contact button"] });
  const fileB = path.join(b.claudeDir, "projects", encodeCwd(shopB), `${SESSION_A}.jsonl`);
  assert.deepEqual(readFileSync(fileB), readFileSync(file));
  assert.match((await b.phd(["sessions"])).stdout, / 1 {2}Contact button\n.*work\/the-shop · .* · saved\n/, "with the folder of this computer");

  // it goes on at B, and comes back to A
  appendLines(fileB, { cwd: shopB, count: 2 });
  await b.phd(["sync", "--no-files"], { cwd: shopB });
  assert.match((await a.phd(["sessions"])).stdout, / · went on at b-mac\n/);
  r = await a.say(["sessions", "open", "contact"], []);
  assert.match(r.stdout, /✓ It went on at b-mac, and the newest part is here now/);
  assert.deepEqual(readFileSync(file), readFileSync(fileB));
  assert.equal(a.started().cwd, shopA);

  // with -p the output is the answer of Claude and nothing else
  appendLines(fileB, { cwd: shopB, count: 1, from: 100 });
  await b.phd(["sync", "--no-files"], { cwd: shopB });
  r = await a.phd(["sessions", "open", "contact", "--", "-p", "x"]);
  assert.deepEqual([r.stdout, /It went on at b-mac/.test(r.stderr)], ["CLAUDE RUNS\n", true]);

  // both went on: the one of this computer is opened as it is, and the person reads that
  appendLines(fileB, { cwd: shopB, count: 3, from: 200 });
  await b.phd(["sync", "--no-files"], { cwd: shopB });
  appendLines(file, { cwd: shopA, count: 1, from: 300 });
  const mine = readFileSync(file);
  r = await a.say(["sessions", "open", "contact"], []);
  assert.match(r.stdout, /It went on at b-mac, and that part is not here: this machine already has a different copy/);
  assert.deepEqual([readFileSync(file), a.started().cwd], [mine, shopA]);
});

test("another person's conversation is neither listed nor opened, and without an answer of the dashboard the local one opens", async () => {
  const c = computer(), shop = makeRepo(c.at("shop"), c.env, LINK());
  const raw = Array.from({ length: 3 }, (_, i) => line(i, { cwd: "/Users/other/shop", sessionId: SESSION_B })).join("");
  fake.sessions.set(SESSION_B, { raw, byteCount: Buffer.byteLength(raw), turnCount: 3, projectId: "p_shop", cwd: "/Users/other/shop", deviceId: "dev_x", deviceName: "other-mac", title: "Theirs", userId: "u_somebody_else", lastActivityAt: "2026-12-14T09:00:00.000Z" });
  assert.match((await c.phd(["sessions", "--cloud"])).stdout, /The dashboard has no conversation of yours yet/);
  assert.match((await c.phd(["sessions", "open", "theirs"])).stderr, /No conversation fits "theirs", on this computer or in the dashboard/);

  c.talk(shop, SESSION_A);
  await c.phd(["sessions", "send", SESSION_A]);
  fake.failNext.push({ match: /claude\/sessions/, status: 503, body: { error: "asleep" }, times: 9 });
  const r = await c.say(["sessions", "open", SESSION_A], []);
  assert.match(r.stdout, /This is how it stood on this computer\.[\s\S]*CLAUDE RUNS/);
  assert.equal(c.started().cwd, shop);
});

test("a pulled conversation keeps its folder here when state.json is gone", async () => {
  const c = computer("a", { signedIn: false }), shop = makeRepo(c.at("shop"), c.env), dir = path.join(c.claudeDir, "projects", encodeCwd(shop));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${SESSION_A}.jsonl`), line(0, { cwd: "/Users/ada/shop" }) + line(1, { cwd: "/Users/ada/shop" }));
  assert.equal(localSessions(c.env)[0].folder, "/Users/ada/shop");
  updateState((s) => { s.links = { [shop]: { projectId: "p_shop", url: "" } }; }, c.env);
  assert.equal(localSessions(c.env)[0].folder, shop);
  assert.deepEqual(readState(c.env).sessions, {});
});
