/** The memory check on a Frappe bench: what is missing on this computer is named, and nothing is written. */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { INDEX_REL, memoryNote, missingMemory } from "../lib/benchMemory.mjs";
import { saveConfig } from "../lib/config.mjs";
import { projectState, readState, updateState } from "../lib/state.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, until, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A } from "./helpers/transcripts.mjs";

let fake;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });

/** A bench with one app of the team's own, one stock app by name and one by its git remote. */
function makeBench(box) {
  const bench = path.join(box.root, "bench");
  writeTree(bench, { Procfile: "web: bench serve\n", "sites/apps.txt": "frappe\nsales_app\n" });
  git(bench, box.env, "init", "-q");
  for (const app of ["sales_app", "erpnext", "renamed_app"]) makeRepo(path.join(bench, "apps", app), box.env, { [`${app}/hooks.py`]: "" });
  git(path.join(bench, "apps", "renamed_app"), box.env, "remote", "add", "upstream", "https://github.com/frappe/some-app.git");
  return bench;
}
const APP = `apps/sales_app/${INDEX_REL}`;

test("names the app's memory and the bench's until each is there", async () => {
  const bench = makeBench(sandbox());
  assert.deepEqual(await missingMemory(bench, "sales_app"), [APP, INDEX_REL]);
  // a folder Claude Code made for its own settings holds no memory
  writeTree(bench, { "apps/sales_app/.claude/settings.local.json": "{}" });
  assert.deepEqual(await missingMemory(bench, "sales_app"), [APP, INDEX_REL]);
  writeTree(bench, { [APP]: "- one\n" });
  assert.deepEqual(await missingMemory(bench, "sales_app"), [INDEX_REL]);
  writeTree(bench, { [INDEX_REL]: "- all\n" });
  assert.deepEqual(await missingMemory(bench, "sales_app"), []);
});

test("never names a stock app, an app that is not here, or a name that is not an app", async () => {
  const box = sandbox();
  const bench = makeBench(box);
  writeTree(bench, { [INDEX_REL]: "- all\n" });
  mkdirSync(path.join(box.root, "elsewhere"));
  symlinkSync(path.join(box.root, "elsewhere"), path.join(bench, "apps", "linked_app"));
  for (const app of ["erpnext", "renamed_app", "not_here", "linked_app", "../../elsewhere", "", null]) assert.deepEqual(await missingMemory(bench, app), [], String(app));
});

test("a stock app is known by its remote also where .git is a file, as in a submodule or a worktree", async () => {
  const box = sandbox();
  const bench = makeBench(box);
  writeTree(bench, { [INDEX_REL]: "- all\n" });
  const remote = '[remote "origin"]\n\turl = https://github.com/frappe/some-app.git\n';
  writeTree(bench, {
    "apps/sub_app/.git": "gitdir: ../../.git/modules/sub_app\n", ".git/modules/sub_app/config": remote,
    "apps/tree_app/.git": `gitdir: ${path.join(box.root, "main", ".git", "worktrees", "tree_app")}\n`,
  });
  writeTree(path.join(box.root, "main", ".git"), { config: remote, "worktrees/tree_app/commondir": "../..\n", "worktrees/tree_app/HEAD": "ref: refs/heads/main\n" });
  for (const app of ["sub_app", "tree_app"]) assert.deepEqual(await missingMemory(bench, app), [], app);
});

test("an app linked on its own answers only for itself, and a folder that is not a bench for nothing", async () => {
  const box = sandbox();
  const bench = makeBench(box);
  const app = path.join(bench, "apps", "sales_app");
  assert.deepEqual(await missingMemory(app, "sales_app"), [APP]);
  assert.deepEqual(await missingMemory(app, null), [APP], "also when no project app was chosen in the dashboard");
  assert.deepEqual(await missingMemory(app, "other_app"), []);
  assert.deepEqual(await missingMemory(makeRepo(path.join(box.root, "website"), box.env, { "README.md": "# site\n" }), "sales_app"), []);
});

test("SessionStart adds the note after the brief, keeps to the cap and writes nothing in the app", async () => {
  const box = sandbox();
  const bench = makeBench(box);
  const longest = "a".repeat(100);     // the longest name an app may have
  makeRepo(path.join(bench, "apps", longest), box.env, { "hooks.py": "" });
  const project = { id: "p_bench", ref: "proj90", name: "Practice bench", framework: "frappe", frappeApp: "sales_app" };
  fake.projects.push(project);
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  writeTree(bench, { ".phd.json": JSON.stringify({ project: "p_bench", url: fake.url }) });
  const start = async (cwd = bench) => {
    const r = await runCli(["hook", "SessionStart"], { env: { ...box.env, CLAUDE_PROJECT_DIR: cwd }, cwd, input: JSON.stringify({ session_id: SESSION_A, cwd, hook_event_name: "SessionStart", source: "startup" }) });
    assert.equal(r.code, 0);
    return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  };

  let said = await start();
  assert.match(said, /standing brief \(start\)[\s\S]*## Missing on this computer\n- `apps\/sales_app\/\.claude\/memory\/MEMORY\.md`\n- `\.claude\/memory\/MEMORY\.md` \(the bench\)\nCreate them before your first change/);
  assert.equal(existsSync(path.join(bench, "apps", "sales_app", ".claude")), false, "phd only looks");
  assert.equal(git(path.join(bench, "apps", "sales_app"), box.env, "status", "--porcelain"), "", "bench update stops on an uncommitted file");

  // a session inside another app of the team's own is told about that app
  fake.sop.push("x".repeat(12_000));    // a brief over the cap gives way to the note
  said = await start(path.join(bench, "apps", longest));
  assert.ok(said.length <= 9900, `${said.length}`);
  assert.ok(said.endsWith(memoryNote([`apps/${longest}/${INDEX_REL}`, INDEX_REL])));
  fake.sop.pop();

  // a dashboard that does not send the rule: Claude would be told to create files, and not to commit them
  project.framework = null;
  assert.doesNotMatch(await start(), /Missing on this computer/);
  project.framework = "frappe";

  writeTree(bench, { [APP]: "- one\n", [INDEX_REL]: "- all\n" });
  assert.doesNotMatch(await start(), /Missing on this computer/);
});

test("every prompt says which app the session is in, so its reminder has that app's steps", async () => {
  const box = sandbox();
  const bench = makeBench(box);
  if (!fake.projects.some((p) => p.id === "p_bench")) fake.projects.push({ id: "p_bench", ref: "proj90", name: "Practice bench", framework: "frappe", frappeApp: "sales_app" });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  writeTree(bench, { ".phd.json": JSON.stringify({ project: "p_bench", url: fake.url }) });
  fake.reset();
  for (const cwd of [bench, path.join(bench, "apps", "sales_app", "sales_app")]) {
    await runCli(["hook", "UserPromptSubmit"], { env: { ...box.env, CLAUDE_PROJECT_DIR: bench }, cwd, input: JSON.stringify({ session_id: SESSION_A, cwd, hook_event_name: "UserPromptSubmit", prompt: "add a field" }) });
  }
  assert.deepEqual(fake.calls("/api/agent/prompt").map((r) => r.body.app), [null, "sales_app"], "null: the bench folder itself, where the project app's memory counts");
});

test("an app that holds a link file for the project of its bench is still one app of it, and one with a project of its own is the whole project", async () => {
  // `phd link` up to 0.3.6 wrote that file; the session was then taken for one in the bench folder, with another app's memory (#card1658)
  const box = sandbox();
  const bench = makeBench(box), app = path.join(bench, "apps", "renamed_app"), link = (project) => ({ ".phd.json": JSON.stringify({ project, url: fake.url }) });
  for (const id of ["p_bench", "p_own"]) if (!fake.projects.some((p) => p.id === id)) fake.projects.push({ id, ref: `proj9${id.length}`, name: id, framework: "frappe", frappeApp: "sales_app" });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  const told = async () => {
    fake.reset();
    const before = readState(box.env).lastWorker?.at;
    for (const [event, more] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "add a field" }]]) await runCli(["hook", event], { env: { ...box.env, CLAUDE_PROJECT_DIR: app }, cwd: app, input: JSON.stringify({ session_id: SESSION_A, cwd: app, hook_event_name: event, ...more }) });
    await until(() => (readState(box.env).lastWorker?.at ?? before) !== before);      // it keeps the app that the dashboard names, and must not come after the line below
    return [fake.calls("/api/agent/briefing")[0].query.app, fake.calls("/api/agent/prompt")[0].body.app];
  };
  // the brief narrows the cards to an app; the prompt only names its memory, which lies in this folder whatever the project is
  writeTree(app, link("p_bench"));
  assert.deepEqual(await told(), [undefined, "renamed_app"], "the bench has no link: nothing says that they belong together");
  writeTree(bench, link("p_bench"));
  assert.deepEqual(await told(), ["renamed_app", "renamed_app"]);
  writeTree(app, link("p_own"));
  assert.deepEqual(await told(), [undefined, "renamed_app"], "a project of its own has nothing to narrow");
  updateState((s) => { projectState(s, "p_own").frappeApp = "renamed_app"; }, box.env);      // as `phd link --create` keeps it
  assert.deepEqual(await told(), [undefined, null], "the project app is this app, so nothing has to be looked up for it");
});

test("in a clone outside a bench a prompt leaves the app out: nobody knows which one it is", async () => {
  // null would name the project app there, and Claude would write its notes into the clone of another one (#card1658)
  const box = sandbox(), clone = makeRepo(path.join(box.root, "code", "renamed_app"), box.env, { "renamed_app/hooks.py": "", ".phd.json": JSON.stringify({ project: "p_bench", url: fake.url }) });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  updateState((s) => { projectState(s, "p_bench").frappeApp = "sales_app"; }, box.env);
  fake.reset();
  await runCli(["hook", "UserPromptSubmit"], { env: { ...box.env, CLAUDE_PROJECT_DIR: clone }, cwd: clone, input: JSON.stringify({ session_id: SESSION_A, cwd: clone, hook_event_name: "UserPromptSubmit", prompt: "add a field" }) });
  assert.equal("app" in fake.calls("/api/agent/prompt")[0].body, false);
});
