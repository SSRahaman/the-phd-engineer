/** `phd setup`: settings.json merge + `--remove` round trip, the skill copy, and MCP registration without the token in argv. */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { manualMcpSteps } from "../lib/install.mjs";
import { HOOK_EVENTS, hookCommand, hooksStatus, MARK, mergeHooks, removeHooks } from "../lib/settings.mjs";
import { cleanup, runCli, sandbox } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

let fake, box;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => { box = sandbox(); });

/** A settings file a real user might have: other settings, their own hooks, one in a group phd will share an event with. */
const USERS = () => ({
  model: "opus",
  permissions: { allow: ["Bash(npm test:*)"] },
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "afplay /System/Library/Sounds/Glass.aiff" }] }],
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "~/bin/guard.sh", timeout: 5 }] }],
    SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hello" }] }],
  },
});
const settingsFile = () => path.join(box.claudeDir, "settings.json");
const read = () => JSON.parse(readFileSync(settingsFile(), "utf8"));

test("merge adds one marked entry per event, with no matcher, and leaves every other hook where it was", () => {
  const s = mergeHooks(USERS(), { cli: "/x/cli.mjs", node: "/usr/bin/node" });
  for (const event of HOOK_EVENTS) {
    const mine = s.hooks[event].flatMap((g) => g.hooks).filter((h) => h.command.includes(MARK));
    assert.equal(mine.length, 1, event);
    assert.equal(mine[0].command, `"/usr/bin/node" "/x/cli.mjs" hook ${event} --phd-managed`);
    assert.equal(s.hooks[event].find((g) => g.hooks.includes(mine[0])).matcher, undefined, "no matcher: SessionStart must fire for startup, resume, clear and compact");
  }
  assert.deepEqual(s.hooks.Stop[0], USERS().hooks.Stop[0]);
  assert.deepEqual(s.hooks.PreToolUse, USERS().hooks.PreToolUse);
  assert.deepEqual(s.hooks.SessionStart[0], USERS().hooks.SessionStart[0]);
  assert.equal(s.model, "opus");
  assert.equal(hookCommand("Stop", { node: "/a b/node", cli: '/p/we"ird$/cli.mjs' }), `"/a b/node" "/p/we\\"ird\\$/cli.mjs" hook Stop --phd-managed`);
});

test("merge is idempotent, and remove restores the user's settings exactly", () => {
  const once = mergeHooks(USERS(), { cli: "/x/cli.mjs" });
  const twice = mergeHooks(structuredClone(once), { cli: "/x/cli.mjs" });
  assert.deepEqual(twice, once);
  const moved = mergeHooks(structuredClone(once), { cli: "/somewhere/else/cli.mjs" });
  assert.equal(moved.hooks.Stop.flatMap((g) => g.hooks).filter((h) => h.command.includes(MARK)).length, 1, "an update replaces, it does not add");

  const { settings, removed } = removeHooks(structuredClone(twice));
  assert.equal(removed, HOOK_EVENTS.length);
  assert.deepEqual(settings, USERS());

  // a managed hook the user moved INTO one of their own groups: only that entry goes
  const shared = USERS();
  shared.hooks.Stop[0].hooks.push({ type: "command", command: `node cli.mjs hook Stop ${MARK}` });
  assert.deepEqual(removeHooks(shared).settings, USERS());
  // nothing but ours → the empty containers go too, the rest stays
  assert.deepEqual(removeHooks(mergeHooks({ theme: "dark" }, { cli: "/x/cli.mjs" })).settings, { theme: "dark" });
  assert.deepEqual(removeHooks({ hooks: {} }), { settings: { hooks: {} }, removed: 0 }, "an empty hooks object that was the user's is left alone");
});

test("phd setup → phd setup → phd setup --remove on a real settings.json", async () => {
  mkdirSync(box.claudeDir, { recursive: true });
  const original = JSON.stringify(USERS(), null, 2) + "\n";
  writeFileSync(settingsFile(), original);
  saveConfig({ url: fake.url, token: TEST_TOKEN }, box.env);

  let r = await runCli(["setup", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /hooks: SessionStart, UserPromptSubmit, PreCompact, Stop, SessionEnd installed in/);
  const installedCli = path.join(box.claudeDir, "skills", "the-phd-engineer", "bin", "cli.mjs");
  for (const f of ["SKILL.md", "bin/cli.mjs", "lib/hooks.mjs", "package.json"]) assert.ok(existsSync(path.join(box.claudeDir, "skills", "the-phd-engineer", f)), `${f} installed`);
  assert.equal(existsSync(path.join(box.claudeDir, "skills", "the-phd-engineer", "test")), false, "the test-suite is not part of the installed skill");
  const after1 = read();
  assert.ok(after1.hooks.Stop.at(-1).hooks[0].command.includes(`"${installedCli}" hook Stop ${MARK}`), "hooks call the installed copy");
  assert.equal(after1.hooks.Stop.at(-1).hooks[0].timeout, 10);
  assert.equal(readFileSync(settingsFile() + ".phd-backup", "utf8"), original, "backed up before the first change");
  assert.deepEqual(hooksStatus(box.env).missing, []);
  assert.equal(hooksStatus(box.env).cliExists, true);

  // the installed hook actually runs (not linked here → silent no-op)
  const viaInstalled = await runCli([], { env: box.env, cwd: box.root });   // sanity: the CLI starts
  assert.equal(viaInstalled.code, 0);

  writeFileSync(settingsFile() + ".phd-backup", "MARKER");
  r = await runCli(["setup", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, /already current in/);
  assert.deepEqual(read(), after1, "the second run changes nothing");
  assert.equal(readFileSync(settingsFile() + ".phd-backup", "utf8"), "MARKER", "the backup is written once, never overwritten");

  r = await runCli(["setup", "--remove", "--no-mcp"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /removed 5 entries/);
  assert.deepEqual(read(), USERS(), "the user's hooks and settings are exactly as before");
});

test("a settings.json that is not valid JSON is never overwritten", async () => {
  writeFileSync(settingsFile(), "{ this is not json");
  const r = await runCli(["setup", "--no-mcp", "--no-skill"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is not valid JSON — it was left untouched/);
  assert.equal(readFileSync(settingsFile(), "utf8"), "{ this is not json");
  assert.equal(hooksStatus(box.env).valid, false);
});

test("MCP registration: the token reaches `claude` on STDIN, never in argv; without `claude` the manual step has no token", async () => {
  // a stand-in `claude` that records how it was called
  const bin = path.join(box.root, "bin");
  mkdirSync(bin);
  const log = path.join(box.root, "claude-calls.log");
  const claudeJson = path.join(box.claudeDir, ".claude.json");
  writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho "ARGV: $*" >> "${log}"\nif [ "$2" = "add-json" ]; then cat > "${claudeJson}.stdin"; printf '{"mcpServers":{"phd":%s}}' "$(cat "${claudeJson}.stdin")" > "${claudeJson}"; fi\nexit 0\n`);
  chmodSync(path.join(bin, "claude"), 0o755);
  saveConfig({ url: fake.url, token: TEST_TOKEN }, box.env);
  // PATH holds ONLY the stand-in (plus /bin for sh and cat): the real `claude` must never be run by a test
  const env = { ...box.env, PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin` };

  let r = await runCli(["setup", "--no-skill"], { env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /MCP: server "phd" registered with Claude Code \(http:\/\/127\.0\.0\.1:\d+\/api\/mcp\)/);
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /ARGV: mcp add-json -s user phd -\n/);
  assert.ok(!calls.includes(TEST_TOKEN), "the token is not in the child's arguments");
  assert.deepEqual(JSON.parse(readFileSync(claudeJson + ".stdin", "utf8")), { type: "http", url: `${fake.url}/api/mcp`, headers: { Authorization: `Bearer ${TEST_TOKEN}` } });
  assert.ok(!(r.stdout + r.stderr).includes(TEST_TOKEN), "and it is not echoed");

  r = await runCli(["setup", "--no-skill", "--stdio"], { env, cwd: box.root });
  const stdio = JSON.parse(readFileSync(claudeJson + ".stdin", "utf8"));
  assert.equal(stdio.type, "stdio");
  assert.deepEqual(stdio.args.slice(-1), ["mcp"]);
  assert.ok(!JSON.stringify(stdio).includes(TEST_TOKEN), "the stdio registration holds no token at all");

  // no `claude` on PATH → manual steps, token-free
  r = await runCli(["setup", "--no-skill"], { env: { ...box.env, PATH: "/nonexistent" }, cwd: box.root });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /MCP: not registered — the `claude` command is not on PATH\. Do it by hand:/);
  assert.match(r.stdout, /claude mcp add --scope user --transport http phd http:\/\/127\.0\.0\.1:\d+\/api\/mcp --header "Authorization: Bearer <token>"/);
  assert.ok(!r.stdout.includes(TEST_TOKEN));
  assert.ok(!manualMcpSteps({ cfg: { url: fake.url, token: TEST_TOKEN }, cli: "/x/cli.mjs" }).join("\n").includes(TEST_TOKEN));
});

test("setup --refresh-families on a machine with no skills folder says the shipped copies stay, and goes on", async () => {
  const box = sandbox();
  // >>> RULE: this runs the REAL sync script, which writes into this package. It may only ever take
  // the branch that changes nothing, so the made-up home must have no skills folder when it starts.
  assert.ok(!existsSync(path.join(box.claudeDir, "skills")), "the sandbox must start without a skills folder");
  const r = await runCli(["setup", "--refresh-families", "--no-mcp", "--no-skill"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /companion skill families: this machine has no ~\/\.claude\/skills folder, so the copies shipped in the package stay/);
  assert.ok(!/companion skill families refreshed/.test(r.stdout));
  assert.ok(!existsSync(path.join(box.claudeDir, "skills")), "--no-skill: nothing was installed either");
});
