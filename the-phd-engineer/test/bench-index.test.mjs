/** What `phd index` and `phd git` tell of a Frappe bench with several apps of one's own (#card1657, #card1659). */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { renameSync, symlinkSync } from "node:fs";
import path from "node:path";
import { isBench, scanBench } from "../lib/index/frappe.mjs";
import { handleMessage } from "../lib/mcp.mjs";
import { readState } from "../lib/state.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

let fake;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });

/** A bench after some weeks: an app of Frappe, two of one's own, a site, and what `bench` keeps beside them. */
function makeBench(box) {
  const bench = writeTree(path.join(box.root, "frappe-bench"), {
    Procfile: "web: bench serve\n",
    "sites/apps.txt": "frappe\nhr_tools\nsales_app\n", "sites/assets/app.js": "",
    "sites/shop.localhost/site_config.json": "{}", "sites/flow-server/flows.json": "{}",
    "archived/apps/old_app-2026-12-20/old_app/hooks.py": "x = 1\n".repeat(400),
    "flow-server/index.js": "run()\n", "env/bin/tool.py": "x = 1\n", "config/redis.py": "x = 1\n", "logs/web.py": "x = 1\n",
    "apps/sales_app.old/sales_app/hooks.py": "x = 1\n",
  });
  git(bench, box.env, "init", "-q");
  makeRepo(path.join(bench, "apps", "frappe"), box.env, { "frappe/hooks.py": "x = 1\n".repeat(900) });
  makeRepo(path.join(bench, "apps", "sales_app"), box.env, { "sales_app/hooks.py": "app_name = 'sales_app'\n", "sales_app/api/orders.py": "import frappe\n", "README.md": "# Sales\n" });
  makeRepo(path.join(bench, "apps", "hr_tools"), box.env, { "hr_tools/hooks.py": "app_name = 'hr_tools'\n" });
  return bench;
}

/** The bench linked to a project of its own on a computer of its own. */
async function linkedBench(name) {
  const box = sandbox(), bench = makeBench(box), env = { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN };
  const run = async (...args) => { const r = await runCli(args, { env, cwd: bench }); assert.equal(r.code, 0, r.stdout + r.stderr); return r.stdout; };
  await run("link", "--create", name);
  const project = fake.projects.find((p) => p.name === name);
  return { bench, env, project, run, index: () => fake.index.get(project.id), facet: () => fake.facets.get(`${project.id}:frappe`).data };
}

test("a site is a folder that holds a site_config.json: that is how bench itself knows its sites", async () => {
  const { sites } = await scanBench(makeBench(sandbox()));
  assert.deepEqual(sites, ["shop.localhost"]);
});

test("without a project app the index holds the apps of one's own, and nothing else of the bench", async () => {
  const { bench, run, index } = await linkedBench("Several apps");
  await run("index");
  const { root, index: sent } = index();
  assert.equal(root, bench);
  assert.deepEqual(sent.dirTree.children.map((c) => c.path).sort(), ["apps/hr_tools", "apps/sales_app"], "Code → Directory begins with the apps");
  assert.equal(sent.dirTree.name, "frappe-bench");
  assert.equal(sent.fileCount, 4);
  assert.deepEqual(sent.features.map((f) => [f.name, f.dirs]).sort(), [["hr_tools", ["apps/hr_tools"]], ["sales_app", ["apps/sales_app"]]], "each app is a feature");
  assert.deepEqual(sent.docs.files, ["apps/sales_app/README.md"], "paths begin at the bench, where Claude works");
});

test("a bench whose copy of Frappe is a link is a bench all the same", async () => {
  // `bench get-app --soft-link` puts a link into `apps/`, and so does a person who keeps Frappe in one place for all benches.
  const { bench, env, run, index } = await linkedBench("Linked Frappe");
  const kept = path.join(env.HOME, "frappe");
  renameSync(path.join(bench, "apps", "frappe"), kept);
  symlinkSync(kept, path.join(bench, "apps", "frappe"));
  await run("index");
  assert.deepEqual(index().index.dirTree.children.map((c) => c.path).sort(), ["apps/hr_tools", "apps/sales_app"], "and nothing else of the bench");
});

test("a bench with stock apps only has an empty index, and phd index says what to do next", async () => {
  const box = sandbox(), env = { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN };
  const bench = writeTree(path.join(box.root, "frappe-bench"), { Procfile: "web: bench serve\n", "sites/apps.txt": "frappe\n" });
  git(bench, box.env, "init", "-q");
  makeRepo(path.join(bench, "apps", "frappe"), box.env, { "frappe/hooks.py": "x = 1\n" });
  const run = async (...args) => { const r = await runCli(args, { env, cwd: bench }); assert.equal(r.code, 0, r.stdout + r.stderr); return r.stdout; };
  await run("link", "--create", "New bench");
  const first = await run("index");
  assert.match(first, /Frappe bench: 1 app \(1 core/);
  assert.match(first, /This bench has no app of your own yet, so the index is empty\. Make your first app with bench new-app, then run phd index again/);
  makeRepo(path.join(bench, "apps", "hr_tools"), box.env, { "hr_tools/hooks.py": "x = 1\n" });
  assert.doesNotMatch(await run("index"), /no app of your own/i);
  const kept = path.join(env.HOME, "hr_tools");
  renameSync(path.join(bench, "apps", "hr_tools"), kept);
  symlinkSync(kept, path.join(bench, "apps", "hr_tools"));
  const linked = await run("index");
  assert.doesNotMatch(linked, /no app of your own/i, "it has one, and phd follows no link");
  assert.match(linked, /hr_tools: a link to a folder somewhere else, so it is not in the index\. Move the folder itself into apps, then run phd index again/);
  assert.equal("leftOut" in fake.index.get(fake.projects.find((p) => p.name === "New bench").id), false, "said here only: such a folder can belong to another dashboard");
});

test("a project with a folder apps that is no bench sends its own repository and its whole index (#card1667)", async () => {
  // A Django project has `apps`, `sites` and a `Procfile` too. Taken for a bench, it sent no state of Git, and was called a Frappe one.
  const box = sandbox(), env = { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN };
  const shop = makeRepo(path.join(box.root, "shop"), box.env, { Procfile: "web: gunicorn shop\n", "manage.py": "x = 1\n", "shop/settings.py": "x = 1\n", "sites/models.py": "x = 1\n", "apps/orders/models.py": "x = 1\n", "apps/people/models.py": "x = 1\n" });
  for (const args of [["link", "--create", "Django shop"], ["index"]]) { const r = await runCli(args, { env, cwd: shop }); assert.equal(r.code, 0, r.stdout + r.stderr); }
  const { root, index } = fake.index.get(fake.projects.find((p) => p.name === "Django shop").id);
  assert.equal(root, shop);
  const folders = index.dirTree.children.map((c) => c.name);
  assert.ok(folders.includes("apps") && folders.includes("shop"), folders.join(", "));
  assert.ok(index.features.some((f) => f.dirs.includes("shop")), "a folder beside apps is still a feature");

  const project = fake.projects.find((p) => p.name === "Django shop"), sent = await runCli(["git"], { env, cwd: shop });
  assert.equal(sent.code, 0, sent.stdout + sent.stderr);
  assert.match(sent.stdout, /sent 1 repo to the dashboard/);
  assert.deepEqual(fake.git.get(project.id).at(-1).repos.map((r) => [r.app ?? null, r.root, r.isRepo]), [[null, shop, true]]);
  assert.doesNotMatch(project.framework ?? "", /frappe/);
  assert.equal(fake.requests.some((r) => r.path.includes(`${project.id}/facets/frappe`)), false);
});

test("one sign of its own is enough for a bench, so its passwords never go to Git unseen", async () => {
  const box = sandbox(), at = (name, files) => { const dir = path.join(box.root, name); writeTree(dir, { "apps/x/y.py": "", ...files }); return dir; };
  assert.equal(await isBench(at("made", { "sites/apps.txt": "" })), true, "right after bench init, before the framework is there");
  assert.equal(await isBench(at("no-list", { "sites/common_site_config.json": "{}" })), true);
  assert.equal(await isBench(at("framework", { "apps/frappe/frappe/hooks.py": "" })), true);
  const elsewhere = at("linked", {});
  symlinkSync(at("the-framework", {}), path.join(elsewhere, "apps", "frappe"));
  assert.equal(await isBench(elsewhere), true, "bench get-app --soft-link");
  assert.equal(await isBench(at("django", { Procfile: "web: gunicorn\n", "sites/models.py": "", "apps.txt": "x\n" })), false);
});

test("the next phd index and phd git follow the project app that was chosen in the dashboard, without phd link and without one request more", async () => {
  const { bench, project, run, index } = await linkedBench("Follows the choice");
  const app = (name) => path.join(bench, "apps", name);
  const asked = async (...args) => { const from = fake.requests.length; await run(...args); return fake.requests.slice(from).map((r) => `${r.method} ${r.path.replace(project.id, "ID")}`).sort(); };
  const whole = await asked("index");
  assert.equal(index().root, bench);

  project.frappeApp = "sales_app";                                   // a person clicks Set as project app
  assert.deepEqual(await asked("index"), whole, "no request more than before");
  assert.equal(index().root, app("sales_app"), "the very next index");
  assert.deepEqual(index().index.dirTree.children.map((c) => c.path), ["sales_app"]);

  project.frappeApp = "hr_tools";
  // the hooks send this after each turn; at a terminal the chosen app comes first, in the first run too
  for (const _ of [1, 2]) assert.match(await run("git"), /^ {2}✓ hr_tools: /, "the project's own app comes first");
  assert.equal(fake.git.get(project.id).at(-1).repos[0].app, "hr_tools", "the project app comes first: a bench can have more apps than one report holds");
  await run("index");
  assert.equal(index().root, app("hr_tools"));

  project.frappeApp = null;
  await run("index");
  assert.equal(index().root, bench, "no app is the project app again");
});

test("the code of an app with a project of its own never goes to the bench, also when it is the project app or the only one", async () => {
  const { bench, env, project, run, index, facet } = await linkedBench("A client's app inside"), inList = () => facet().apps.find((a) => a.name === "sales_app");
  const elsewhere = (name) => writeTree(path.join(bench, "apps", name), { ".phd.json": JSON.stringify({ project: "p_client", url: "https://client.example.com" }) });
  await run("index");
  assert.deepEqual(inList().modules, ["api"]);
  project.frappeApp = "sales_app"; elsewhere("sales_app");
  await run("index");
  assert.deepEqual([inList().branch, inList().modules], ["main", []], "the list of the bench names the app of another dashboard, and not what is in it");
  assert.equal(index().root, path.join(bench, "apps", "hr_tools"), "the other one is what the bench has");
  elsewhere("hr_tools");
  const said = await run("index");
  assert.deepEqual([index().root, index().index.fileCount], [bench, 0]);
  assert.match(said, /Each app of your own in this bench has a project of its own, so the index of the bench is empty/);
  assert.doesNotMatch(said, /no app of your own yet/);
  assert.deepEqual(readState(env).projects[project.id].apart, ["apps/hr_tools", "apps/sales_app"], "phd link --all reads there that nothing is left to do");
});

test("a dashboard from before that does not name the project app changes nothing: the choice counts from the next phd link", async () => {
  const { bench, project, run, index } = await linkedBench("Older dashboard");
  fake.tellsApp = false;
  try {
    project.frappeApp = "sales_app";
    await run("index");
    assert.equal(index().root, bench);
    await run("link");
    for (const _ of [1, 2]) { await run("index"); assert.equal(index().root, path.join(bench, "apps", "sales_app"), "and an answer without a word about it takes nothing back"); }
  } finally { fake.tellsApp = true; }
});

test("an app that phd linked to the project of its bench says where the whole bench reports from", async () => {
  // `phd` up to 0.3.6 wrote such a `.phd.json`: from then on this folder stood for the whole bench (#card1657)
  const { bench, env, project, run } = await linkedBench("Whole bench");
  const app = path.join(bench, "apps", "hr_tools"), before = () => fake.git.get(project.id)?.length;
  await run("git");
  writeTree(app, { ".phd.json": JSON.stringify({ project: project.id, url: fake.url }) });
  const was = before(), r = await runCli(["git"], { env, cwd: app });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(before(), was);
  assert.match(r.stdout, new RegExp(`The dashboard keeps its report of the whole bench\\. Run phd git in ${bench}\\n`));
  assert.doesNotMatch(r.stdout, /sent 1 repo/);
});

test("phd index --app says that it was asked for in the bench", async () => {
  const { bench, run, index } = await linkedBench("Asked for");
  await run("index", "--app", "hr_tools");
  assert.deepEqual([index().root, index().bench], [path.join(bench, "apps", "hr_tools"), bench]);
});

test("an app that the bench does not have is refused with the names of those it has, and the index that is stored stays (#card1797)", async () => {
  const { bench, env, project, run, index } = await linkedBench("A slip of the pen"), app = (name) => path.join(bench, "apps", name);
  await run("index", "--app", "sales_app");
  const from = fake.requests.length, sent = () => fake.requests.slice(from).filter((r) => r.method === "PUT").map((r) => r.path);
  const asked = async (name, cwd = bench) => { const r = await runCli(["index", "--app", name], { env, cwd }); assert.equal(r.code, 1, r.stdout); return r.stderr; };
  const none = 'There is no app "shpo" in this bench, so nothing was sent. Its apps are hr_tools, sales_app and frappe';
  assert.ok((await asked("shpo")).includes(none));
  const { result } = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_index_project", arguments: { app: "shpo" } } }, { env: { ...env, CLAUDE_PROJECT_DIR: bench }, cwd: bench });
  assert.deepEqual([result.isError, result.content[0].text], [true, none]);

  const kept = path.join(env.HOME, "hr_tools");
  renameSync(app("hr_tools"), kept);
  symlinkSync(kept, app("hr_tools"));
  assert.match(await asked("hr_tools"), /hr_tools: a link to a folder somewhere else, so it is not in the index\. Move the folder itself into apps, then run phd index again/);
  assert.deepEqual([sent(), index().root], [[], app("sales_app")]);

  const shop = makeRepo(path.join(env.HOME, "shop"), env, { "src/a.js": "x\n", ".phd.json": JSON.stringify({ project: project.id, url: fake.url }) });
  assert.ok((await asked("shpo", shop)).includes(`${shop} is not a Frappe bench, so it has no app "shpo". Nothing was sent. Leave the app out to index the whole folder`));
  assert.deepEqual(sent(), []);
});

test("an app that is only remembered and is gone is no fault: the index falls back, or the hooks would stop (#card1797)", async () => {
  const { bench, project, run, index } = await linkedBench("An app that was removed");
  project.frappeApp = "gone_app";
  await run("index");
  assert.equal(index().root, bench);
});

test("what the list of a bench has no room for is said by phd index, and is no part of the list (#card1797)", async () => {
  const { bench, run, facet } = await linkedBench("More than the list holds");
  assert.doesNotMatch(await run("index"), /names/);
  const keys = Object.keys(facet());
  const some = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(String(i).padStart(3, "0"))));
  writeTree(bench, { ...some(79, (i) => [`apps/z${i}/.git/HEAD`, ""]), ...some(82, (i) => [`apps/sales_app/sales_app/m${i}/x.txt`, ""]), ...some(101, (i) => [`sites/s${i}.localhost/site_config.json`, "{}"]) });
  assert.match(await run("index"), /\n {4}The list of this bench names 80 of 82 apps, 80 of 83 folders of sales_app and 100 of 102 sites\n/);
  assert.deepEqual([facet().apps.length, facet().apps.find((a) => a.name === "sales_app").modules.length, facet().sites.length], [80, 80, 100]);
  assert.deepEqual(Object.keys(facet()), keys);
});

test("of a bench with more than 40 apps phd git and Claude's tool say how many are in the report, and which are not (#card1797)", async () => {
  const { bench, env, run, project } = await linkedBench("Very many apps");
  for (let i = 1; i <= 42; i++) writeTree(path.join(bench, "apps", `z${String(i).padStart(2, "0")}`), { ".git/HEAD": "" });
  const said = "40 of 45 apps were sent, the most that the dashboard takes of one bench. Not sent: z38, z39, z40, z41 and z42";
  assert.ok((await run("git")).includes(`\n    ${said}\n`));
  assert.equal(fake.git.get(project.id).at(-1).repos.length, 40);
  const { result } = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_git_sync" } }, { env: { ...env, CLAUDE_PROJECT_DIR: bench }, cwd: bench });
  assert.deepEqual(JSON.parse(result.content[0].text).leftOut, [said]);
});

test("an app that is linked to another dashboard keeps its commits and its changed files for that one (#card1715)", async () => {
  const { bench, run, project } = await linkedBench("Bench with a client's app"), app = path.join(bench, "apps", "sales_app"), last = () => fake.git.get(project.id).at(-1).repos;
  writeTree(app, { "sales_app/hooks.py": "app_name = 'sales_app'\nsecret_plan = 1\n", ".phd.json": JSON.stringify({ project: "p_other", url: fake.url }) });
  await run("git");
  assert.equal(last().find((r) => r.app === "sales_app").lastCommit.subject, "first commit", "one with a project of its own on this dashboard stays as it was");
  writeTree(app, { ".phd.json": JSON.stringify({ project: "p_client", url: "https://client.example.com" }) });
  const said = await run("git"), row = last().find((r) => r.app === "sales_app");
  assert.deepEqual([row.isRepo, row.elsewhere, row.lastCommit, row.log, row.changed, row.changedCount, row.upstream], [true, true, null, [], [], 0, null]);
  assert.doesNotMatch(JSON.stringify(last()), /sales_app\/hooks\.py/);
  assert.match(said, /sales_app: is linked to another dashboard\. Its commits and changed files stay there/);
  assert.equal(last().find((r) => r.app === "hr_tools").elsewhere, undefined);
});
