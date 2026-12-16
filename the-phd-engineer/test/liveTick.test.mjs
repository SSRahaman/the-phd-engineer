/**
 * The throttle behind the upload DURING a turn (lib/liveTick.mjs): when a session is due, what
 * taking the slot writes, and what it must never touch. The hook end to end — the real CLI, a
 * fake dashboard — is in hooks.test.mjs; this file is the module alone, with its own clock.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIVE_GAP_MS, LIVE_SESSION_ID, liveClaim, liveDir, liveDue, liveForget } from "../lib/liveTick.mjs";
import { SESSION_ID } from "../lib/sessions.mjs";
import { cleanup, sandbox } from "./helpers/fixtures.mjs";
import { SESSION_A, SESSION_B } from "./helpers/transcripts.mjs";

let box;
beforeEach(() => { box = sandbox(); });
after(() => cleanup());

const NOW = 1_800_000_000_000;
const stamp = (id) => path.join(box.configDir, "live", `s-${id}`);

test("the session id pattern is the upload's own", () => {
  assert.equal(LIVE_SESSION_ID.source, SESSION_ID.source);
  assert.equal(LIVE_SESSION_ID.flags, SESSION_ID.flags);
});

test("due → claimed → not due for the gap → due again; each session has its own slot", () => {
  assert.equal(liveDir(box.env), path.join(box.configDir, "live"));
  assert.equal(liveDue(box.env, SESSION_A, NOW), true, "never uploaded from here");
  assert.equal(existsSync(liveDir(box.env)), false, "asking writes nothing");

  assert.equal(liveClaim(box.env, SESSION_A, NOW), true);
  assert.equal(Math.round(lstatSync(stamp(SESSION_A)).mtimeMs), NOW, "the stamp carries the time of the claim");
  assert.equal(statSync(stamp(SESSION_A)).size, 0, "and nothing else");
  assert.equal(liveClaim(box.env, SESSION_A, NOW), false, "taken");
  assert.equal(liveDue(box.env, SESSION_A, NOW + LIVE_GAP_MS - 1), false);
  assert.equal(liveClaim(box.env, SESSION_A, NOW + LIVE_GAP_MS - 1), false);
  assert.equal(Math.round(lstatSync(stamp(SESSION_A)).mtimeMs), NOW, "a refused claim does not move the stamp");
  assert.equal(liveDue(box.env, SESSION_A, NOW + LIVE_GAP_MS), true);

  assert.equal(liveDue(box.env, SESSION_B, NOW), true, "another session is not held back by this one");
  assert.equal(liveClaim(box.env, SESSION_B, NOW), true);
  assert.equal(liveClaim(box.env, SESSION_A, NOW + LIVE_GAP_MS), true);
  assert.equal(Math.round(lstatSync(stamp(SESSION_A)).mtimeMs), NOW + LIVE_GAP_MS);
  assert.equal(LIVE_GAP_MS, 20_000);
});

test("a stamp from the future (the clock was set back) does not silence the hook", () => {
  liveClaim(box.env, SESSION_A, NOW + 3 * 60 * 60_000);
  assert.equal(liveDue(box.env, SESSION_A, NOW), true);
  assert.equal(liveClaim(box.env, SESSION_A, NOW), true);
  assert.equal(Math.round(lstatSync(stamp(SESSION_A)).mtimeMs), NOW, "and the claim puts it right");
  // a few seconds ahead is ordinary clock drift, not a reason to upload on every tool call
  liveClaim(box.env, SESSION_B, NOW + 5000);
  assert.equal(liveDue(box.env, SESSION_B, NOW), false);
});

test("an id that is not a session id is never due and never becomes a file", () => {
  for (const id of ["", "short", "../../../etc", "a/b/c/d/e/f/g/h", "a".repeat(121), "with space 1234", "semi;colon;1234", null, undefined, 12345678, {}, ["0a1b2c3d-1111"]]) {
    assert.equal(liveDue(box.env, id, NOW), false, JSON.stringify(id));
    assert.equal(liveClaim(box.env, id, NOW), false, JSON.stringify(id));
    liveForget(box.env, id);
  }
  assert.equal(existsSync(liveDir(box.env)), false);
  // eight dots match the pattern; the prefix makes it an ordinary file name inside the folder
  assert.equal(liveClaim(box.env, "........", NOW), true);
  assert.deepEqual(readdirSync(liveDir(box.env)), ["s-........"]);
});

test("a stamp that was replaced by a link: the file it points at is neither emptied nor touched", { skip: process.platform === "win32" }, () => {
  const precious = path.join(box.home, "precious.txt");
  writeFileSync(precious, "do not empty me");
  utimesSync(precious, 1_000_000, 1_000_000);
  mkdirSync(liveDir(box.env), { recursive: true });
  symlinkSync(precious, stamp(SESSION_A));
  utimesSync(precious, 1_000_000, 1_000_000);
  assert.equal(liveClaim(box.env, SESSION_A, NOW), true);
  assert.equal(readFileSync(precious, "utf8"), "do not empty me");
  assert.equal(statSync(precious).mtimeMs, 1_000_000_000, "its time is its own");
  assert.equal(lstatSync(stamp(SESSION_A)).isSymbolicLink(), true);
  assert.equal(liveDue(box.env, SESSION_A, NOW + 1000), false, "the link itself carries the stamp's time");
  liveForget(box.env, SESSION_A);
  assert.equal(existsSync(precious), true, "forgetting removes the link, not its target");
  assert.equal(readFileSync(precious, "utf8"), "do not empty me");
});

test("a stamp that cannot be written means no live upload — never an upload on every tool call", () => {
  mkdirSync(box.configDir, { recursive: true });
  writeFileSync(path.join(box.configDir, "live"), "a file where the folder should be");
  assert.equal(liveDue(box.env, SESSION_A, NOW), true, "nothing says it was uploaded");
  assert.equal(liveClaim(box.env, SESSION_A, NOW), false, "but the slot cannot be taken, so the hook must not go on");
  assert.equal(readFileSync(path.join(box.configDir, "live"), "utf8"), "a file where the folder should be");
});

test("taking a slot sweeps the stamps nobody touched for a day — only stamps, only in this folder", () => {
  const DAY = 24 * 60 * 60_000;
  liveClaim(box.env, SESSION_B, NOW - DAY - 60_000);             // a session that ended without a SessionEnd
  liveClaim(box.env, "recent-session-0001", NOW - DAY + 60_000);  // still inside the day
  const other = path.join(liveDir(box.env), "notes.txt");        // not a stamp: not ours to remove
  writeFileSync(other, "x");
  utimesSync(other, (NOW - 10 * DAY) / 1000, (NOW - 10 * DAY) / 1000);
  const outside = path.join(box.configDir, "s-outside");
  writeFileSync(outside, "x");
  utimesSync(outside, (NOW - 10 * DAY) / 1000, (NOW - 10 * DAY) / 1000);

  assert.equal(liveClaim(box.env, SESSION_A, NOW), true);
  assert.deepEqual(readdirSync(liveDir(box.env)).sort(), ["notes.txt", "s-recent-session-0001", `s-${SESSION_A}`].sort());
  assert.equal(existsSync(outside), true);
});

test("forget removes one session's stamp and nothing else", () => {
  liveClaim(box.env, SESSION_A, NOW);
  liveClaim(box.env, SESSION_B, NOW);
  liveForget(box.env, SESSION_A);
  assert.deepEqual(readdirSync(liveDir(box.env)), [`s-${SESSION_B}`]);
  liveForget(box.env, SESSION_A);                                 // twice is fine
  assert.equal(liveDue(box.env, SESSION_A, NOW), true, "a resumed session uploads at its first tool call");
});

test("what runs after EVERY tool call loads almost nothing: no module of the agent but paths.mjs", () => {
  // >>> WHY: bin/cli.mjs asks liveDue before it loads lib/hooks.mjs. One import added here — the
  // config, the state file, the lock — and every tool call in every session pays for it.
  const imports = (file) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^\s*import\s[^;]*?from\s+"([^"]+)"|^\s*import\s+"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm)].map((m) => m[1] ?? m[2] ?? m[3]).sort();
  assert.deepEqual(imports("../lib/liveTick.mjs"), ["./paths.mjs", "node:fs", "node:path"]);
  assert.deepEqual(imports("../lib/stdin.mjs"), []);
  assert.ok(imports("../lib/paths.mjs").every((m) => m.startsWith("node:")), "paths.mjs itself reads no other module of the agent");
  // …and the CLI asks before it loads the hook module
  const cli = readFileSync(new URL("../bin/cli.mjs", import.meta.url), "utf8");
  const ask = cli.indexOf("liveDue(process.env, sessionId)");
  const load = cli.indexOf('import("../lib/hooks.mjs")');
  assert.ok(ask > 0 && load > 0 && ask < load, "the PostToolUse check comes before lib/hooks.mjs is imported");
});
