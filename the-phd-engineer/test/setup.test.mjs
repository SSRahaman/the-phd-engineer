/** `phd setup`: settings.json merge + `--remove` round trip, the skill copy, and MCP registration without the token in argv. */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { installSkill, manualMcpSteps, olderVersion } from "../lib/install.mjs";
import { HOOK_EVENTS, hookCommand, hooksStatus, MARK, mergeHooks, removeHooks } from "../lib/settings.mjs";
import { cleanup, runCli, sandbox, tempDir, writeTree } from "./helpers/fixtures.mjs";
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

/** The group that phd writes for an event. Only the word before a push has a filter: Claude waits for that hook. */
const GROUP = (event, command) => (event === "PreToolUse"
  ? { matcher: "Bash", hooks: [{ type: "command", if: "Bash(git *push*)", command, timeout: 10 }] }
  : { hooks: [{ type: "command", command, timeout: 10 }] });

test("merge adds one marked entry per event, a matcher only for the push, and leaves every other hook where it was", () => {
  const s = mergeHooks(USERS(), { cli: "/x/cli.mjs", node: "/usr/bin/node" });
  for (const event of HOOK_EVENTS) {
    const mine = s.hooks[event].flatMap((g) => g.hooks).filter((h) => h.command.includes(MARK));
    assert.equal(mine.length, 1, event);
    assert.equal(mine[0].command, `"/usr/bin/node" "/x/cli.mjs" hook ${event} --phd-managed`);
    assert.equal(s.hooks[event].find((g) => g.hooks.includes(mine[0])).matcher, event === "PreToolUse" ? "Bash" : undefined, "no matcher: SessionStart must fire for startup, resume, clear and compact");
  }
  assert.deepEqual(s.hooks.Stop[0], USERS().hooks.Stop[0]);
  assert.deepEqual(s.hooks.PreToolUse.slice(0, -1), USERS().hooks.PreToolUse, "the person's own guard on Bash stays, and comes first");
  assert.deepEqual(s.hooks.SessionStart[0], USERS().hooks.SessionStart[0]);
  assert.equal(s.model, "opus");
  assert.equal(hookCommand("Stop", { node: "/a b/node", cli: '/p/we"ird$/cli.mjs' }), `"/a b/node" "/p/we\\"ird\\$/cli.mjs" hook Stop --phd-managed`);
});

test("the seven events: the same list in settings and in the plugin's hooks.json, each a plain command hook and nothing more", () => {
  assert.deepEqual(HOOK_EVENTS, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop", "SessionEnd"]);
  const plugin = JSON.parse(readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(plugin.hooks), HOOK_EVENTS, "an event added in one place and forgotten in the other");
  for (const event of HOOK_EVENTS) {
    assert.deepEqual(plugin.hooks[event], [GROUP(event, `node "\${CLAUDE_PLUGIN_ROOT}/bin/cli.mjs" hook ${event}`)], event);
  }
  // >>> WHY the exact keys: an entry has to be read by every Claude Code version that knows the
  // event. `async` (run in the background) is documented, but which versions know it was not
  // established — so no entry carries a key beyond these three. The one exception is `if` for the
  // push (Claude Code 2.1.85, March 2026): without it every command of Claude would wait for the hook.
  const mine = mergeHooks({}, { cli: "/x/cli.mjs", node: "/usr/bin/node" });
  for (const event of HOOK_EVENTS) {
    assert.deepEqual(mine.hooks[event], [GROUP(event, `"/usr/bin/node" "/x/cli.mjs" hook ${event} --phd-managed`)], event);
  }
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
  assert.match(r.stdout, /hooks: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop, SessionEnd installed in/);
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
  assert.match(r.stdout, /removed 7 entries/);
  assert.deepEqual(read(), USERS(), "the user's hooks and settings are exactly as before");
});

// ---------------------------------------------------------------- phd setup --update (the end of Connect's command)

const PACKAGE = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const skillFile = (...parts) => path.join(box.claudeDir, "skills", "the-phd-engineer", ...parts);
const skillVersion = () => JSON.parse(readFileSync(skillFile("package.json"), "utf8")).version;
/** Make the installed copy look like an earlier release. */
function age(version) {
  writeFileSync(skillFile("package.json"), JSON.stringify({ ...PACKAGE, version }));
  writeFileSync(skillFile("SKILL.md"), "# an earlier release\n");
}

test("setup --update brings the skill copy and the hooks to this version, and touches nothing else", async () => {
  writeFileSync(settingsFile(), JSON.stringify(USERS()));
  saveConfig({ url: fake.url, token: TEST_TOKEN }, box.env);
  let r = await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  age("0.3.1");
  writeFileSync(skillFile("my-notes.md"), "mine");
  const s = read();
  delete s.hooks.PostToolUse;                       // events the earlier releases did not have: 0.3.1 this one,
  s.hooks.PreToolUse.pop();                         // and 0.3.6 the word before a push
  assert.deepEqual(s.hooks.PreToolUse, USERS().hooks.PreToolUse);
  writeFileSync(settingsFile(), JSON.stringify(s));
  const config = readFileSync(path.join(box.configDir, "config.json"), "utf8");

  r = await runCli(["doctor"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, new RegExp(`✗ the skill in .* is 0\\.3\\.1, phd is ${PACKAGE.version.replaceAll(".", "\\.")}\\n\\s+fix: phd setup --update`));

  // a stand-in `claude` that must not be called: an update starts neither it nor background sync
  const bin = path.join(box.root, "bin"), called = path.join(box.root, "claude-was-called");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "claude"), `#!/bin/sh\ntouch "${called}"\n`, { mode: 0o755 });
  const env = { ...box.env, PATH: `${bin}${path.delimiter}${box.env.PATH}` };
  r = await runCli(["setup", "--update"], { env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`skill: 0\\.3\\.1 → ${PACKAGE.version.replaceAll(".", "\\.")} in `));
  assert.match(r.stdout, /Devices shows .* for this computer/);
  assert.equal(skillVersion(), PACKAGE.version);
  assert.notEqual(readFileSync(skillFile("SKILL.md"), "utf8"), "# an earlier release\n");
  assert.equal(readFileSync(skillFile("my-notes.md"), "utf8"), "mine", "a file of the owner's stays");
  assert.deepEqual(hooksStatus(box.env).missing, [], "the new event was added");
  assert.deepEqual(read().hooks.PreToolUse, [...USERS().hooks.PreToolUse, GROUP("PreToolUse", hookCommand("PreToolUse", { cli: skillFile("bin", "cli.mjs") }))]);
  assert.ok(!existsSync(called), "no MCP registration");
  assert.ok(!existsSync(path.join(box.configDir, "locks", "docs-watch")), "background sync was not started");
  const now = JSON.parse(readFileSync(path.join(box.configDir, "config.json"), "utf8"));
  assert.equal(now.token, JSON.parse(config).token);
  assert.ok(!existsSync(path.join(box.claudeDir, "skills", "ui-ux-pro-max")), "a design skill that was not chosen is not added");

  r = await runCli(["doctor"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, new RegExp(`✓ skill ${PACKAGE.version.replaceAll(".", "\\.")} installed in`));
});

test("setup --update on a computer that was never set up changes nothing and names the next commands", async () => {
  const r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /phd login --url https:\/\/<your dashboard>, then phd setup/);
  assert.ok(!existsSync(path.join(box.claudeDir, "skills")));
  assert.ok(!existsSync(settingsFile()));

  // a first install is a success, also beside a settings file that needs a repair
  writeFileSync(settingsFile(), "{ this is not json");
  const beside = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(beside.code, 0, beside.stderr);
  assert.match(beside.stdout, /then phd setup[\s\S]*is not valid JSON\. Repair it before phd setup/);
  assert.equal(readFileSync(settingsFile(), "utf8"), "{ this is not json");
});

test("setup --update leaves a linked skill folder and a newer copy as they are, and refreshes only the design skills setup installed", async () => {
  // a link to a folder of the owner's
  const own = writeTree(tempDir("phd-own-"), { "SKILL.md": "# the owner's clone\n", "package.json": JSON.stringify({ version: "0.1.0" }) });
  mkdirSync(path.join(box.claudeDir, "skills"), { recursive: true });
  symlinkSync(own, skillFile());
  let r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /is a link to .*, so it was left as it is/);
  assert.equal(readFileSync(path.join(own, "SKILL.md"), "utf8"), "# the owner's clone\n");
  assert.ok(!existsSync(path.join(own, "bin")), "nothing was written through the link");
  r = await runCli(["doctor"], { env: box.env, cwd: box.root });
  assert.ok(r.stdout.includes(`fix: update the folder it links to: ${own}`));

  // a copy from a later release, beside one design skill of setup's and one of the owner's
  box = sandbox();
  await runCli(["setup", "--no-mcp"], { env: box.env, cwd: box.root });
  const design = (name) => path.join(box.claudeDir, "skills", name);
  age("99.0.0");
  const later = read();
  later.hooks.SubagentStop = [{ hooks: [{ type: "command", command: `"node" "${skillFile("bin", "cli.mjs")}" hook SubagentStop ${MARK}` }] }];
  writeFileSync(settingsFile(), JSON.stringify(later));
  r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, /is 99\.0\.0, newer than this phd/);
  assert.doesNotMatch(r.stdout, /Restart Claude Code/);
  assert.equal(skillVersion(), "99.0.0", "never a downgrade");
  assert.deepEqual(read(), later, "a hook the later release added stays");
  age("0.3.1");
  writeFileSync(path.join(design("ui-ux-pro-max"), "SKILL.md"), "# old\n");
  rmSync(path.join(design("brand"), ".phd-bundled"));
  writeFileSync(path.join(design("brand"), "SKILL.md"), "# the owner's\n");
  rmSync(design("slides"), { recursive: true });
  writeFileSync(path.join(design("ui-ux-pro-max"), "my-palette.md"), "mine");
  r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.notEqual(readFileSync(path.join(design("ui-ux-pro-max"), "SKILL.md"), "utf8"), "# old\n");
  assert.equal(readFileSync(path.join(design("brand"), "SKILL.md"), "utf8"), "# the owner's\n");
  assert.ok(!existsSync(design("slides")), "a design skill the person removed does not come back");
  assert.equal(readFileSync(path.join(design("ui-ux-pro-max"), "my-palette.md"), "utf8"), "mine", "an update removes nothing the person added");
});

test("setup --update never writes through a link inside the skill folder", async () => {
  await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  age("0.3.1");
  const own = writeTree(tempDir("phd-stow-"), { "stacks.md": "# my edit\n" });
  rmSync(skillFile("references"), { recursive: true });
  symlinkSync(own, skillFile("references"));
  const r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes(`because they are links: ${skillFile("references")}`));
  assert.equal(readFileSync(path.join(own, "stacks.md"), "utf8"), "# my edit\n");
  assert.equal(skillVersion(), PACKAGE.version);
});

test("setup --update moves the hooks off an older separate install, and doctor names it", async () => {
  await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  const old = writeTree(tempDir("phd-npm-"), { "package.json": JSON.stringify({ version: "0.3.1" }), "bin/cli.mjs": "" });
  const s = JSON.parse(readFileSync(settingsFile(), "utf8").replaceAll(skillFile("bin", "cli.mjs"), path.join(old, "bin", "cli.mjs")));
  writeFileSync(settingsFile(), JSON.stringify(s));
  let r = await runCli(["doctor"], { env: box.env, cwd: box.root });
  assert.match(r.stdout, /✗ the hooks call .*, which is 0\.3\.1\. phd is .*\n\s+fix: phd setup --update/);
  r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(hooksStatus(box.env).cli, skillFile("bin", "cli.mjs"));
});

test("setup --update keeps a copy that is only the skill free of hooks and tools", async () => {
  await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  await runCli(["setup", "--remove", "--no-mcp"], { env: box.env, cwd: box.root });
  for (const name of [".claude-plugin", ".mcp.json", "hooks"]) rmSync(skillFile(name), { recursive: true });
  age("0.3.1");
  let r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(skillVersion(), PACKAGE.version);
  for (const name of [".claude-plugin", ".mcp.json", "hooks"]) assert.ok(!existsSync(skillFile(name)), name);
  assert.deepEqual(hooksStatus(box.env).installed, []);
  // phd setup is the person's choice to add them
  r = await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  assert.ok(existsSync(skillFile(".claude-plugin", "plugin.json")));
});

test("a pre-release counts by its numbers, and a version that cannot be read is older", () => {
  for (const [a, b, older] of [["0.3.9", "0.3.10", true], ["0.4.0-rc.1", "0.3.3", false], ["0.3.3", "0.4.0-rc.1", true], ["0.3.3", "0.3.3", false], [null, "0.3.3", true], ["new", "0.3.3", true]]) assert.equal(olderVersion(a, b), older, `${a} ${b}`);
});

test("a Windows hook path comes back as it was written", () => {
  const cli = "C:\\Users\\me\\$x\\cli.mjs";
  writeFileSync(settingsFile(), JSON.stringify(mergeHooks({}, { cli, node: "node" })));
  assert.equal(hooksStatus(box.env).cli, cli);
});

test("setup --update with a settings file it cannot read still updates the skill, and says what to fix", async () => {
  await runCli(["setup", "--no-mcp", "--no-design"], { env: box.env, cwd: box.root });
  age("0.3.1");
  writeFileSync(settingsFile(), "{ this is not json");
  const r = await runCli(["setup", "--update"], { env: box.env, cwd: box.root });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is not valid JSON — it was left untouched/);
  assert.equal(skillVersion(), PACKAGE.version);
  assert.equal(readFileSync(settingsFile(), "utf8"), "{ this is not json");
});

test("setup makes the documentation folders in a linked project, and none in another repository", async () => {
  const run = (cwd) => runCli(["setup", "--no-mcp", "--no-skill", "--no-design"], { env: box.env, cwd });
  const linked = writeTree(tempDir("phd-linked-"), { ".phd.json": JSON.stringify({ project: "p1" }), "src/a.js": "" }), other = tempDir("phd-other-");
  for (const dir of [linked, other]) spawnSync("git", ["init", "-q", dir]);
  assert.equal((await run(other)).code, 0);
  assert.equal(existsSync(path.join(other, "phd documentation")), false, "the Guide says: any folder will do");
  const r = await run(path.join(linked, "src"));
  assert.match(r.stdout, /Documentation folders ready in .*phd documentation/);
  assert.equal(existsSync(path.join(linked, "phd documentation", "user documentation", "screen shots")), true);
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

// ---------------------------------------------------------------- a skill this package took over

/** A made-up package: `programming/nextjs` is the old mirrored copy, `stacks/nextjs` its replacement. */
function takeoverPackage(files) {
  const root = tempDir("phd-pkg-");
  writeTree(root, { "SKILL.md": "# the skill\n", "programming/react/SKILL.md": "# react\n", ...files });
  return root;
}
const TAKEOVER = {
  version: 1,
  ownedFamilies: [{ id: "stacks", dir: "stacks", router: "references/stack-skills.md", source: "repo" }],
  authoredInMirrored: [],
  transferred: [{ name: "nextjs", from: "programming", to: "stacks", on: "2026-12-16", why: "Written in this repository now." }],
  installTopLevel: [],
  installOnRequest: [],
};
const installed = (b, ...parts) => path.join(b.claudeDir, "skills", "the-phd-engineer", ...parts);

test("an upgrade removes the old copy of a skill the package took over, and nothing else", () => {
  const b = sandbox();
  // the machine has the previous version installed: the mirrored copy, and a file of the owner's beside it
  writeTree(installed(b), { "programming/nextjs/SKILL.md": "# the old mirrored copy\n", "programming/nextjs/references/a.md": "old", "programming/react/notes.md": "the owner's own file", "my-notes.md": "mine" });
  const root = takeoverPackage({ "stacks/nextjs/SKILL.md": "# written here\n", "stacks/nextjs/.authored": "" });
  const r = installSkill(b.env, { root, manifest: TAKEOVER });
  assert.deepEqual(r.removed, ["programming/nextjs"]);
  assert.ok(!existsSync(installed(b, "programming", "nextjs")));
  assert.equal(readFileSync(installed(b, "stacks", "nextjs", "SKILL.md"), "utf8"), "# written here\n");
  assert.equal(readFileSync(installed(b, "programming", "react", "notes.md"), "utf8"), "the owner's own file");
  assert.equal(readFileSync(installed(b, "my-notes.md"), "utf8"), "mine");
  assert.deepEqual(installSkill(b.env, { root, manifest: TAKEOVER }).removed, [], "a second run has nothing left to remove");
});

test("a transfer that is only listed removes nothing: the old copy stays until its replacement is installed", () => {
  const b = sandbox();
  writeTree(installed(b), { "programming/nextjs/SKILL.md": "# the old mirrored copy\n" });
  // the package still ships the mirrored copy and has no stacks/nextjs yet
  const root = takeoverPackage({ "programming/nextjs/SKILL.md": "# the mirrored copy, refreshed\n", "stacks/registry.json": "{}" });
  const r = installSkill(b.env, { root, manifest: TAKEOVER });
  assert.deepEqual(r.removed, []);
  assert.equal(readFileSync(installed(b, "programming", "nextjs", "SKILL.md"), "utf8"), "# the mirrored copy, refreshed\n");
  // a folder named like the replacement, with no SKILL.md in it, is not a replacement
  const half = takeoverPackage({ "stacks/nextjs/notes.md": "half written" });
  assert.deepEqual(installSkill(b.env, { root: half, manifest: TAKEOVER }).removed, []);
  assert.ok(existsSync(installed(b, "programming", "nextjs", "SKILL.md")));
});

test("the removal never goes through a link, and a manifest that cannot be read removes nothing", () => {
  const root = takeoverPackage({ "stacks/nextjs/SKILL.md": "# written here\n" });

  // the old copy is a link to a folder of the owner's
  const a = sandbox();
  const precious = writeTree(tempDir("phd-own-"), { "SKILL.md": "# the owner's own nextjs\n" });
  mkdirSync(installed(a, "programming"), { recursive: true });
  symlinkSync(precious, installed(a, "programming", "nextjs"));
  assert.deepEqual(installSkill(a.env, { root, manifest: TAKEOVER }).removed, []);
  assert.equal(readFileSync(path.join(precious, "SKILL.md"), "utf8"), "# the owner's own nextjs\n");
  assert.ok(lstatSync(installed(a, "programming", "nextjs")).isSymbolicLink(), "the link itself is left as it is");

  // the family folder is a link
  const c = sandbox();
  const elsewhere = writeTree(tempDir("phd-own-"), { "nextjs/SKILL.md": "# kept elsewhere\n" });
  mkdirSync(installed(c), { recursive: true });
  symlinkSync(elsewhere, installed(c, "programming"));
  const noReact = takeoverPackage({ "stacks/nextjs/SKILL.md": "# written here\n" });
  rmSync(path.join(noReact, "programming"), { recursive: true });   // so the copy itself writes nothing through the link
  assert.deepEqual(installSkill(c.env, { root: noReact, manifest: TAKEOVER }).removed, []);
  assert.equal(readFileSync(path.join(elsewhere, "nextjs", "SKILL.md"), "utf8"), "# kept elsewhere\n");

  // the installed folder itself is a link (say, to the owner's own checkout)
  const f = sandbox();
  const checkout = writeTree(tempDir("phd-own-"), { "programming/nextjs/SKILL.md": "# in the owner's checkout\n" });
  mkdirSync(path.join(f.claudeDir, "skills"), { recursive: true });
  symlinkSync(checkout, installed(f));
  assert.deepEqual(installSkill(f.env, { root, manifest: TAKEOVER }).removed, []);
  assert.equal(readFileSync(path.join(checkout, "programming", "nextjs", "SKILL.md"), "utf8"), "# in the owner's checkout\n");

  // no manifest in the package: the copy succeeds, nothing is removed, nothing is thrown
  const d = sandbox();
  writeTree(installed(d), { "programming/nextjs/SKILL.md": "# the old mirrored copy\n" });
  const r = installSkill(d.env, { root });
  assert.equal(r.inPlace, false);
  assert.ok(r.copied > 0);
  assert.deepEqual(r.removed, []);
  assert.ok(existsSync(installed(d, "programming", "nextjs", "SKILL.md")));

  // the manifest names the transfer itself, read from the package: same result as a handed-in one
  const e = sandbox();
  writeTree(installed(e), { "programming/nextjs/SKILL.md": "# the old mirrored copy\n" });
  const withManifest = takeoverPackage({ "stacks/nextjs/SKILL.md": "# written here\n", "skills.manifest.json": JSON.stringify(TAKEOVER) });
  assert.deepEqual(installSkill(e.env, { root: withManifest }).removed, ["programming/nextjs"]);
});
