/**
 * A bench and a linked folder keep their report in the dashboard up to date by themselves (#card1668, lib/upkeep.mjs):
 * what is sent, when, and above all when nothing is.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentVersion } from "../lib/api.mjs";
import { clientFor } from "../lib/client.mjs";
import { loadConfig, saveConfig } from "../lib/config.mjs";
import { tryLock } from "../lib/lock.mjs";
import { CLI_PATH, lockDir } from "../lib/paths.mjs";
import { rememberLink } from "../lib/project.mjs";
import { importCache } from "../lib/push.mjs";
import { chooseBackgroundSync } from "../lib/receiver.mjs";
import { installHooks } from "../lib/settings.mjs";
import { projectState, readState, updateState } from "../lib/state.mjs";
import { upkeep } from "../lib/upkeep.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, until, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_0123456789abcdef01234567", OLD = "0.3.6";
let fake, box, bench, cfg;

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.facets.clear(); fake.index.clear(); fake.git.clear(); fake.failNext.length = 0; fake.tellsApp = true;
  fake.projects = [
    { id: "p_bench", ref: "proj2", name: "Shop bench", framework: "frappe", frappeApp: null, repoUrl: null },
    { id: "p_site", ref: "proj3", name: "Website", framework: "nextjs", frappeApp: null, repoUrl: null },
  ];
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "test box" }, box.env);
  cfg = loadConfig({ env: box.env, cwd: box.root });
  bench = makeBench("shop-bench");
});

const linkFile = (project) => JSON.stringify({ project, url: fake.url });
const app = (dir, name, version = "1.0.0") => makeRepo(path.join(dir, "apps", name), box.env, { [`${name}/hooks.py`]: `app_name = "${name}"\n`, [`${name}/__init__.py`]: `__version__ = "${version}"\n`, [`${name}/api.py`]: "import frappe\n" });
/** A bench with Frappe, two apps of one's own and one site. `linked`: with the files that `phd link` leaves. */
function makeBench(name, project = "p_bench") {
  const dir = writeTree(path.join(box.root, name), { "sites/apps.txt": "frappe\nhr_tools\nsales_app\n", "sites/common_site_config.json": "{}", "sites/shop.localhost/site_config.json": "{}", ".phd.json": linkFile(project) });
  git(dir, box.env, "init", "-q");
  app(dir, "frappe", "16.1.0"); app(dir, "sales_app"); app(dir, "hr_tools");
  linked(dir, project);
  return dir;
}
const linked = (dir, project) => {
  rememberLink(box.env, { root: dir, projectId: project, url: fake.url });
  const { name, ref } = fake.projects.find((p) => p.id === project);
  updateState((s) => { s.links[dir].posted = true; Object.assign(projectState(s, project), { name, ref }); }, box.env);
};
const folder = (name, project) => { const dir = makeRepo(path.join(box.root, name), box.env, { "package.json": "{}", "src/index.js": "export const a = 1;\n", ".phd.json": linkFile(project) }); linked(dir, project); return dir; };

const look = (root = bench, projectId = "p_bench", more = {}) => upkeep({ api: clientFor(cfg, box.env, { timeoutMs: 5000 }), cfg, env: box.env, root, projectId, ...more });
/** What went up since the last question, in short: "facets/frappe" and "index". What the apps offer (#card1670) goes with the index and has tests of its own. */
const sent = () => { const out = fake.requests.filter((q) => q.method === "PUT").map((q) => q.path.split("/").slice(4).join("/")).filter((p) => p !== "app-api"); fake.reset(); return out; };
const known = (id = "p_bench") => readState(box.env).projects[id] ?? {};
const apps = () => fake.facets.get("p_bench:frappe").data.apps;
const change = (id, fn) => updateState((s) => fn(projectState(s, id)), box.env);

test("a bench that is linked and was never indexed sends the list of its apps and its code index, once", async () => {
  assert.equal((await look()).sent, "index");
  assert.deepEqual(sent(), ["facets/frappe", "index"]);
  assert.deepEqual(apps().map((a) => a.name), ["frappe", "hr_tools", "sales_app"]);
  assert.equal((await look()).sent, null);
  assert.deepEqual(fake.requests, [], "nothing changed: not one request");
});

test("what phd up to 0.3.6 sent is sent once more by this phd, although its marks say when and not from where", async () => {
  change("p_bench", (p) => { p.indexedAt = "2026-12-20T10:00:00.000Z"; p.gitPushedAt = p.indexedAt; });
  assert.equal((await look()).sent, "index");
  assert.deepEqual(sent(), ["facets/frappe", "index"]);
  await look();
  assert.deepEqual(sent(), []);
});

test("a version, a branch, an address or a site that changes sends the list alone; an app of one's own sends the index too", async () => {
  await look(); sent();
  const sales = path.join(bench, "apps", "sales_app");
  const changes = {
    version: () => writeFileSync(path.join(sales, "sales_app", "__init__.py"), '__version__ = "1.1.0"\n'),
    branch: () => git(sales, box.env, "switch", "-q", "-c", "version-16"),
    address: () => git(sales, box.env, "remote", "add", "origin", "https://github.com/demo-work/sales_app.git"),
    site: () => writeTree(bench, { "sites/second.localhost/site_config.json": "{}" }),
    "an app of Frappe": () => { app(bench, "erpnext", "16.0.1"); git(path.join(bench, "apps", "erpnext"), box.env, "remote", "add", "origin", "https://github.com/frappe/erpnext"); },
  };
  for (const [what, happens] of Object.entries(changes)) {
    happens();
    assert.equal((await look()).sent, "list", what);
    assert.deepEqual(sent(), ["facets/frappe"], what);
    await look();
    assert.deepEqual(sent(), [], `${what}: once`);
  }
  assert.deepEqual(apps().find((a) => a.name === "sales_app"), { name: "sales_app", version: "1.1.0", branch: "version-16", core: false, remoteUrl: "https://github.com/demo-work/sales_app.git", modules: [] });
  app(bench, "stock_tools");
  assert.equal((await look()).sent, "index", "an app came");
  assert.deepEqual(sent(), ["facets/frappe", "index"]);
  rmSync(path.join(bench, "apps", "stock_tools"), { recursive: true });
  assert.equal((await look()).sent, "index", "and went");
  assert.deepEqual([sent(), (await look()).sent], [["facets/frappe", "index"], null]);
});

test("a newer phd sends what an older one had read, and an older one never takes its place", async () => {
  await look(); sent();
  change("p_bench", (p) => { p.told.phd = OLD; });
  assert.equal((await look()).sent, "index");
  assert.equal(known().told.phd, agentVersion());
  sent();
  // the hooks run from a copy, and the command can be newer than it
  change("p_bench", (p) => { p.told.phd = "99.0.0"; });
  assert.equal((await look()).sent, null);
  assert.deepEqual(sent(), []);
});

test("phd index leaves the same marks, so nothing goes up twice", async () => {
  const r = await runCli(["index"], { env: box.env, cwd: bench });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sent(), ["facets/frappe", "index"]);
  assert.equal((await look()).sent, null);
  assert.deepEqual(sent(), []);
});

test("the first answer in a bench sends one list of what each app offers, and phd index sends them whatever was sent before (#card1717)", async () => {
  const lists = () => { const out = fake.requests.filter((q) => q.path.endsWith("/app-api")).map((q) => q.body.data.app); fake.reset(); return out; };
  const { did } = await worker("Stop");
  assert.ok(did.includes("index"), String(did));
  assert.deepEqual(lists(), ["hr_tools", "sales_app"]);
  assert.equal((await runCli(["index"], { env: box.env, cwd: bench })).code, 0);
  assert.deepEqual(lists(), ["hr_tools", "sales_app"]);
});

test("a folder that is no bench sends its index again after an update of phd, and only if it had sent one", async () => {
  const site = folder("website", "p_site");
  assert.equal((await look(site, "p_site")).sent, null, "phd link sends no index, and neither does this");
  assert.equal((await runCli(["index"], { env: box.env, cwd: site })).code, 0);
  sent();
  assert.equal((await look(site, "p_site")).sent, null);
  change("p_site", (p) => { p.told.phd = OLD; });
  assert.equal((await look(site, "p_site")).sent, "index");
  assert.deepEqual(sent(), ["index"]);
  // the marks of 0.3.6
  change("p_site", (p) => { delete p.told; });
  assert.equal((await look(site, "p_site")).sent, "index");
});

test("of two folders of one project only the one the dashboard shows is sent", async () => {
  const site = folder("website", "p_site"), copy = folder("website-copy", "p_site");
  for (const dir of [copy, site]) assert.equal((await runCli(["index"], { env: box.env, cwd: dir })).code, 0);
  sent();
  change("p_site", (p) => { p.told.phd = OLD; });
  assert.deepEqual(await look(copy, "p_site"), { sent: null, other: site });
  assert.deepEqual(sent(), []);
  // The marks of 0.3.6 name no folder. What `phd index` keeps for its next run does.
  change("p_site", (p) => { delete p.told; });
  const at = (dir, time) => utimesSync(importCache(box.env, "p_site", dir), new Date(time), new Date(time));
  at(site, "2026-12-20T10:00:00Z"); at(copy, "2026-12-21T10:00:00Z");
  assert.equal((await look(site, "p_site")).other, copy);
  assert.equal((await look(copy, "p_site")).sent, "index");
  // that folder is gone: the other one speaks for the project
  rmSync(copy, { recursive: true });
  change("p_site", (p) => { p.told.phd = OLD; });
  assert.equal((await look(site, "p_site")).sent, "index");
});

/** Another computer sends the code index of a project, `minutes` from now. */
const fromOffice = (id, minutes = 1) => fake.index.set(id, { deviceId: "dev_office0123456789abcdef", deviceName: "Office Mac", root: "/home/alex/code", at: new Date(Date.now() + minutes * 60_000).toISOString() });

test("an update of phd never puts the copy of this computer in the place of what another computer sent later", async () => {
  // An old clone at home: its update took the place of the newest code from the office, and no answer there brought it back.
  const site = folder("website", "p_site");
  for (const dir of [site, bench]) assert.equal((await runCli(["index"], { env: box.env, cwd: dir })).code, 0);
  for (const marks of ["0.3.6", "told"]) for (const [dir, id] of [[site, "p_site"], [bench, "p_bench"]]) {
    fromOffice(id);
    change(id, (p) => { if (marks === "told") p.told.phd = OLD; else delete p.told; });
    sent();
    assert.deepEqual(await look(dir, id), { sent: null, shown: "Office Mac" }, `${id}, ${marks}`);
    assert.deepEqual(sent(), [], `${id}, ${marks}`);
    assert.equal((await look(dir, id)).sent, null);
    assert.deepEqual(fake.requests, [], "it asks once, and not at every answer");
  }
  // What changes here is news, whoever sent last: somebody works on this computer now.
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "-c", "version-16");
  assert.equal((await look()).sent, "list");
  app(bench, "stock_tools");
  assert.equal((await look()).sent, "index");
  // also when phd is updated between the change and the look
  fromOffice("p_bench");
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "main");
  change("p_bench", (p) => { p.told.phd = OLD; });
  assert.equal((await look()).sent, "list");
  assert.equal((await look()).sent, null);
  // This computer was the last one: its update sends what the new phd reads.
  fromOffice("p_site", -60);
  change("p_site", (p) => { p.told.phd = OLD; });
  assert.equal((await look(site, "p_site")).sent, "index");
  // and a person who asks for it is not asked back
  fromOffice("p_site");
  sent();
  assert.equal((await runCli(["index"], { env: box.env, cwd: site })).code, 0);
  assert.deepEqual(sent(), ["index"]);
});

test("a bench that is not there at the moment is never reported as empty", async () => {
  await look(); sent();
  const away = path.join(box.root, "disk");
  renameSync(path.join(bench, "apps"), away);
  for (const how of ["no folder", "a link that leads nowhere", "an empty folder"]) {
    if (how === "a link that leads nowhere") symlinkSync(path.join(box.root, "not-there"), path.join(bench, "apps"));
    if (how === "an empty folder") { rmSync(path.join(bench, "apps")); mkdirSync(path.join(bench, "apps")); }
    for (const marks of ["told", "0.3.6"]) {
      if (marks === "0.3.6") change("p_bench", (p) => { delete p.told; delete p.benchApps; });
      else change("p_bench", (p) => { p.told = { root: bench, phd: OLD, bench: "x", own: ["hr_tools", "sales_app"] }; });
      assert.equal((await look()).sent, null, `${how}, ${marks}`);
      assert.deepEqual(sent(), [], `${how}, ${marks}`);
    }
  }
  rmSync(path.join(bench, "apps"), { recursive: true });
  renameSync(away, path.join(bench, "apps"));
  assert.equal((await look()).sent, "index", "it is back");
});

test("an index that did not get through waits a day, and phd index does not", async () => {
  fake.failNext.push({ match: /PUT .*\/index$/, status: 500, times: 9 });
  await assert.rejects(look());
  assert.deepEqual(sent().slice(0, 2), ["facets/frappe", "index"]);
  assert.equal((await look()).sent, null, "not at every answer");
  assert.deepEqual(sent(), [], "and the list did get through");
  writeTree(bench, { "sites/second.localhost/site_config.json": "{}" });
  assert.equal((await look()).sent, "list", "news of the bench does not wait for it");
  fake.failNext.length = 0; sent();
  change("p_bench", (p) => { p.indexTriedAt = new Date(Date.now() - 25 * 3600_000).toISOString(); });
  assert.equal((await look()).sent, "index", "a day later");
  assert.equal(known().indexTriedAt, undefined, "so the next app is not held up");
  app(bench, "stock_tools");
  assert.equal((await look()).sent, "index");
  change("p_bench", (p) => { p.told.phd = OLD; p.indexTriedAt = new Date().toISOString(); });
  assert.equal((await look(bench, "p_bench", { byHand: true })).sent, "index", "a person who waits for it does not wait a day");
});

test("a list that got lost goes with the next look, and one that the dashboard refuses waits a day", async () => {
  await look(); sent();
  const site = (name) => writeTree(bench, { [`sites/${name}/site_config.json`]: "{}" });
  site("second.localhost");
  fake.failNext.push({ match: /PUT .*\/facets\/frappe$/, status: 500, times: 1 });
  await assert.rejects(look());
  assert.equal((await look()).sent, "list");
  // such as the bench of a product whose project is in the Bin: every answer in the folder of the product would ask again
  site("third.localhost"); sent();
  fake.failNext.push({ match: /PUT .*\/facets\/frappe$/, status: 404, times: 3 });
  await assert.rejects(look());
  assert.equal((await look()).sent, null, "not at every answer");
  assert.deepEqual(sent(), ["facets/frappe"]);
  await assert.rejects(look(bench, "p_bench", { byHand: true }), "a person who waits for it does not wait a day");
  change("p_bench", (p) => { p.refusedAt = new Date(Date.now() - 25 * 3600_000).toISOString(); });
  await assert.rejects(look(), "a day later");
  assert.equal((await look(bench, "p_bench", { byHand: true })).sent, "list");
  site("fourth.localhost");
  assert.equal((await look()).sent, "list", "it got through, so the next one waits for nothing");
});

test("a .phd.json left over in an app: the bench is looked after, and never that app", async () => {
  // `phd link` up to 0.3.6 wrote the project of the bench into the app, and the hooks take the nearest file.
  const hr = path.join(bench, "apps", "hr_tools");
  writeFileSync(path.join(hr, ".phd.json"), linkFile("p_bench"));
  linked(hr, "p_bench");
  assert.equal((await look(hr)).sent, "index");
  assert.equal(fake.index.get("p_bench").root, bench);
  sent();
  assert.equal((await look(hr)).sent, null);
  // an older phd in that app had the last word
  change("p_bench", (p) => { p.told = { root: hr, phd: OLD }; });
  assert.equal((await look()).sent, "index");
  // an app with a project of its own is a folder like others
  writeFileSync(path.join(hr, ".phd.json"), linkFile("p_site"));
  linked(hr, "p_site");
  sent();
  assert.equal((await look(hr, "p_site")).sent, null);
  assert.deepEqual(sent(), []);
});

test("a dashboard of an earlier release does not name the project app, and gets the same", async () => {
  fake.tellsApp = false;
  assert.equal((await look()).sent, "index");
  assert.equal((await look()).sent, null);
});

test("the project app that a person chooses in the dashboard has its code index there with the next answer", async () => {
  const project = fake.projects.find((p) => p.id === "p_bench");
  await look(); sent();
  assert.equal(fake.index.get("p_bench").root, bench, "nobody chose one: the whole bench");
  project.frappeApp = "sales_app";
  assert.equal((await look()).sent, null, "this computer has not heard of it");
  await worker("Stop");      // the answer to the state of Git names it
  assert.equal(fake.index.get("p_bench").root, path.join(bench, "apps", "sales_app"));
  sent();
  assert.equal((await look()).sent, null);
  // somebody asks for the code of another app by hand: that choice is not turned back by the next answer
  assert.equal((await runCli(["index", "--app", "hr_tools"], { env: box.env, cwd: bench })).code, 0);
  await worker("Stop");
  assert.equal(fake.index.get("p_bench").root, path.join(bench, "apps", "hr_tools"));
  project.frappeApp = null;
  await worker("Stop");
  assert.equal(fake.index.get("p_bench").root, bench);
});

test("a session in the folder of a product hears of the project app of its bench once a day, without a question more", async () => {
  const shop = makeRepo(path.join(box.root, "Shop"), box.env, { "README.md": "Shop\n", ".phd.json": linkFile("p_shop") });
  fake.projects.push({ id: "p_shop", ref: "proj4", name: "Shop", framework: "other", frappeApp: null, repoUrl: null });
  linked(shop, "p_shop");
  bench = makeBench("Shop/shop-bench");
  fake.accounts = {};
  try {
    await look();
    await worker("SessionStart", shop);
    assert.equal(fake.index.get("p_bench").root, bench, "nobody chose one: the whole bench");
    fake.projects.find((p) => p.id === "p_bench").frappeApp = "sales_app";
    sent();
    await worker("SessionStart", shop);
    assert.deepEqual(fake.requests.filter((q) => q.path === "/api/agent/accounts"), [], "it was asked today");
    for (const id of ["p_shop", "p_bench"]) change(id, (p) => { p.gitAccounts.at = new Date(Date.now() - 25 * 3_600_000).toISOString(); });
    await worker("SessionStart", shop);
    assert.equal(fake.requests.filter((q) => q.path === "/api/agent/accounts").length, 2, "each project once, as before");
    assert.equal(fake.index.get("p_bench").root, path.join(bench, "apps", "sales_app"));
    // a dashboard from before that does not name it: the choice stays
    fake.tellsApp = false;
    for (const id of ["p_shop", "p_bench"]) change(id, (p) => { p.gitAccounts.at = new Date(Date.now() - 25 * 3_600_000).toISOString(); });
    await worker("SessionStart", shop);
    assert.equal(known().frappeApp, "sales_app");
  } finally { fake.accounts = null; }
});

test("a session in the folder of a product looks after the bench in it, and after nothing else", async () => {
  // the way `phd link --all` leaves it: the product, a phone app and the bench each have a project
  const shop = makeRepo(path.join(box.root, "Shop"), box.env, { "README.md": "Shop\n", ".phd.json": linkFile("p_shop") });
  fake.projects.push(...[["p_shop", "proj4", "Shop"], ["p_other_bench", "proj5", "Other bench"]].map(([id, ref, name]) => ({ id, ref, name, framework: "other", frappeApp: null, repoUrl: null })));
  linked(shop, "p_shop");
  bench = makeBench("Shop/shop-bench");
  const mobile = folder("Shop/mobile", "p_site");
  change("p_site", (p) => { p.told = { root: mobile, phd: OLD }; });
  const outside = makeBench("other-bench", "p_other_bench");
  await look(); sent();
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "-c", "version-16");
  const w = await worker("Stop", shop);
  assert.ok(w.did.includes("list"), JSON.stringify(w));
  assert.equal(apps().find((a) => a.name === "sales_app").branch, "version-16");
  assert.ok(existsSync(outside) && !fake.facets.has("p_other_bench:frappe"), "a bench somewhere else has its own sessions");
  assert.ok(!fake.index.has("p_site"), "the other services have theirs");
  sent();
  await worker("SessionStart", shop);
  assert.deepEqual(sent().filter((p) => /index|facets/.test(p)), []);
  // what the app offers now goes from there too, for the phone app beside it
  writeTree(bench, { "apps/sales_app/sales_app/api.py": "import frappe\n\n@frappe.whitelist()\ndef create_order(customer):\n    return 1\n" });
  fake.reset();
  await worker("Stop", shop);
  assert.deepEqual(fake.requests.filter((q) => q.path.endsWith("/app-api")).map((q) => q.path), ["/api/projects/p_bench/app-api"]);
  // and the state of Git of its apps, for the table: a report when something changed, and no request without
  const reports = async () => {
    fake.reset();
    await worker("Stop", shop);
    return fake.requests.filter((q) => q.path.endsWith("/git/snapshot")).map((q) => q.path.split("/")[3]);
  };
  await reports();
  assert.deepEqual(await reports(), ["p_shop"], "nothing changed in the bench");
  writeTree(bench, { "apps/sales_app/notes.txt": "today\n" });
  assert.deepEqual(await reports(), ["p_shop", "p_bench"]);
  assert.ok(fake.git.get("p_bench").at(-1).repos.find((r) => r.app === "sales_app").changed.some((c) => c.path === "notes.txt"));
  assert.deepEqual(await reports(), ["p_shop"]);
  sent();
  // one of them cannot be sent: the others are looked at all the same
  change("p_shop", (p) => { p.told = { root: shop, phd: OLD }; });
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "main");
  fake.failNext.push({ match: /PUT .*p_shop\/index$/, status: 400, times: 1 });
  assert.ok((await worker("Stop", shop)).did.includes("list"));
});

test("two looks in one moment send it once, and one that was killed holds up nobody", async () => {
  const both = await Promise.all([look(), look()]);
  assert.deepEqual(both.map((r) => r.sent).sort(), ["index", null].sort());
  assert.deepEqual(sent(), ["facets/frappe", "index"]);
  const lock = tryLock(path.join(lockDir(box.env), "upkeep-p_bench.lock"));
  writeTree(bench, { "sites/second.localhost/site_config.json": "{}" });
  assert.deepEqual(await look(), { sent: null, busy: true }, "another phd is at it");
  lock.release();
  assert.equal((await look()).sent, "list");
});

/* ── the hooks, end to end ── */

const hook = (event, cwd = bench) => {
  const { file } = writeTranscript(box.claudeDir, { cwd, count: 4 });
  return runCli(["hook", event], { env: { ...box.env, CLAUDE_PROJECT_DIR: cwd }, cwd, input: JSON.stringify({ session_id: SESSION_A, transcript_path: file, cwd, hook_event_name: event, source: "startup" }) });
};
/** Run one hook and wait for its worker. → what the worker did */
async function worker(event, cwd) {
  updateState((s) => { delete s.lastWorker; for (const p of Object.values(s.projects)) delete p.gitAt; }, box.env);
  const r = await hook(event, cwd);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.ms < 3000, `fast (${r.ms} ms)`);
  const w = await until(() => readState(box.env).lastWorker);
  assert.ok(w, `a worker for ${event}`);
  return w;
}

test("a session start brings a bench up to date, an answer what changed since, and nothing goes up without a change", async () => {
  const start = await worker("SessionStart");
  assert.ok(start.did.includes("index"), String(start.did));
  assert.deepEqual(sent().filter((p) => p !== "files"), ["facets/frappe", "index"]);
  assert.ok(!(await worker("SessionStart")).did.includes("index"));
  assert.deepEqual(sent(), []);
  await worker("Stop");
  assert.deepEqual(sent().filter((p) => /index|facets/.test(p)), []);
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "-c", "version-16");
  const answer = await worker("Stop");
  assert.ok(answer.did.includes("list"), String(answer.did));
  assert.deepEqual(sent().filter((p) => /index|facets/.test(p)), ["facets/frappe"]);
  assert.equal(apps().find((a) => a.name === "sales_app").branch, "version-16");
});

test("where a person switched background sync on, a session start looks all the same", async () => {
  chooseBackgroundSync(box.env, true);
  mkdirSync(lockDir(box.env), { recursive: true });
  const running = tryLock(path.join(lockDir(box.env), "docs-watch"));      // as if it ran: the test starts none
  await worker("Stop"); await look(); sent();      // the computer is known by now
  git(path.join(bench, "apps", "sales_app"), box.env, "switch", "-q", "-c", "version-16");
  const w = await worker("SessionStart");
  running.release();
  assert.ok(w.did.includes("list"), JSON.stringify(w));
});

test("a project in the Bin gets nothing, and the session starts all the same", async () => {
  await worker("Stop"); sent();
  fake.projects = fake.projects.filter((p) => p.id !== "p_bench");
  change("p_bench", (p) => { p.told.phd = OLD; delete p.gitAt; });
  const r = await hook("SessionStart");
  assert.equal(r.code, 0);
  await worker("Stop");
  assert.deepEqual(sent().filter((p) => /index|facets/.test(p)), []);
});

/* ── phd setup --update: one line for every linked folder ── */

const installed = () => installHooks(box.env, { cli: CLI_PATH });
const update = async (cwd = box.root) => { const r = await runCli(["setup", "--update"], { env: box.env, cwd }); assert.equal(r.code, 0, r.stdout + r.stderr); return r.stdout; };

test("phd setup --update brings every linked folder up to date, with one line for each", async () => {
  installed();
  const site = folder("website", "p_site"), copy = folder("website-copy", "p_site");
  for (const dir of [bench, copy, site]) assert.equal((await runCli(["index"], { env: box.env, cwd: dir })).code, 0);
  change("p_bench", (p) => { p.told.phd = OLD; });
  change("p_site", (p) => { p.told.phd = OLD; });
  sent();
  let out = await update();
  assert.match(out, /Your linked folders\n/);
  assert.match(out, /✓ shop-bench +Shop bench #proj2 · its apps and its code index were sent\n/);
  assert.match(out, /✓ website +Website #proj3 · its code index was sent\n/);
  assert.match(out, new RegExp(`- website-copy +Website #proj3 · the dashboard shows ${site} for this project\\n`));
  assert.deepEqual(sent(), ["facets/frappe", "index", "index"]);
  out = await update();
  assert.match(out, /✓ shop-bench +Shop bench #proj2 · nothing has changed\n/);
  assert.deepEqual(sent(), []);
  fromOffice("p_site");
  change("p_site", (p) => { p.told.phd = OLD; });
  assert.match(await update(), /- website +Website #proj3 · the dashboard shows it as it is on Office Mac\. phd index in that folder sends this one\n/);
  assert.deepEqual(sent(), []);
});

test("phd setup --update says why a folder was not sent, and stops when nobody answers", async () => {
  installed();
  await look();
  fake.projects = fake.projects.filter((p) => p.id !== "p_bench");
  change("p_bench", (p) => { p.told.phd = OLD; });
  assert.match(await update(), /○ shop-bench +Shop bench #proj2 · not sent: its project is not in this dashboard\. It can be in the Bin there\n/);
  const url = fake.url;
  await fake.close();
  const out = await update();
  assert.match(out, /Devices was not told/);
  assert.doesNotMatch(out, /shop-bench|Your linked folders|The others were not looked at/, "one sentence about the line is enough");
  await fake.comeBack();
  assert.equal(fake.url, url);
});

test("phd setup --update asks a dashboard that does not answer for three folders and not for thirty, and says all the same what is open", async () => {
  installed();
  neglect();
  for (const n of [1, 2, 3, 4, 5]) { fake.projects.push({ id: `p_${n}`, ref: `proj1${n}`, name: `Site ${n}`, framework: null, frappeApp: null, repoUrl: null }); folder(`site-${n}`, `p_${n}`); change(`p_${n}`, (p) => { p.indexedAt = "2026-12-20T10:00:00.000Z"; }); }
  fake.failNext.push({ match: /projects\/p_\d\/index$/, status: 503, body: { error: "busy" }, times: 99 });
  let out = await update();
  assert.deepEqual(out.split("Your linked folders")[1].match(/^ {2}[✓○-] \S+/gmu), ["  ✓ shop-bench", "  ○ site-1", "  ○ site-2", "  ○ site-3"]);
  assert.match(out, /! The others were not looked at: the dashboard does not answer\. Run phd setup --update again later\n/);
  assert.match(out, OPEN);
  // signed out half way: the same for what was found before
  fake.failNext.length = 0;
  fake.failNext.push({ match: /projects\/p_\d\/index$/, status: 401, body: { error: "unauthorized" }, times: 99 });
  out = await update();
  assert.match(out, /! The others were not looked at: .*phd login/); assert.match(out, OPEN);
});

/* ── what only a person decides ── */

const OPEN = /passwords of this bench are in its Git repository/, LEFT = /hr_tools has a \.phd\.json that is left over from an older phd/;
function neglect() {
  git(bench, box.env, "add", "-f", "sites/common_site_config.json");
  git(bench, box.env, "commit", "-q", "-m", "everything");
  writeFileSync(path.join(bench, "apps", "hr_tools", ".phd.json"), linkFile("p_bench"));
}

test("passwords in Git and a left-over .phd.json are named with the command, in doctor, status and after an update", async () => {
  installed();
  const run = async (command, cwd = bench) => (await runCli([command], { env: box.env, cwd })).stdout;
  writeFileSync(path.join(bench, ".gitignore"), "/sites/\n/archived/\n/archived_sites/\n/flow-server/\n");
  for (const command of ["doctor", "status"]) assert.doesNotMatch(await run(command), /phd link --all/, command);
  assert.doesNotMatch(await update(), /phd link --all/);
  neglect();
  for (const cwd of [bench, path.join(bench, "apps", "sales_app"), path.join(bench, "apps", "hr_tools")]) {
    const said = await run("doctor", cwd);
    assert.match(said, OPEN); assert.match(said, LEFT);
    assert.match(said, /fix: phd link --all /);
  }
  const status = await run("status");
  assert.match(status, OPEN); assert.match(status, LEFT); assert.match(status, /phd link --all/);
  const after = await update();
  assert.match(after, OPEN); assert.match(after, LEFT); assert.ok(after.includes(`phd link --all in ${bench}`));
  writeFileSync(path.join(bench, ".gitignore"), "/sites/\n");
  git(bench, box.env, "rm", "-q", "--cached", "sites/common_site_config.json");
  assert.match(await run("doctor"), /the Git repository of this bench does not leave out its passwords/);
});

test("a session start tells the person once a day, and only when there is something to decide", async () => {
  const line = async () => JSON.parse((await hook("SessionStart")).stdout).systemMessage ?? "";
  writeFileSync(path.join(bench, ".gitignore"), "/sites/\n/archived/\n/archived_sites/\n/flow-server/\n");
  assert.equal(await line(), "");
  neglect();
  assert.equal(await line(), "", "it looked today");
  change("p_bench", (p) => { p.openAt = new Date(Date.now() - 25 * 3600_000).toISOString(); });
  const said = await line();
  assert.match(said, OPEN); assert.match(said, LEFT);
  assert.ok(said.includes(`phd link --all in ${bench}`), said);
  assert.equal(await line(), "", "once a day");
});

test("a start in the folder of a product names what is open in the bench in it, once a day for each (#card1715)", async () => {
  const shop = makeRepo(path.join(box.root, "Shop"), box.env, { "README.md": "Shop\n", ".phd.json": linkFile("p_shop") });
  fake.projects.push({ id: "p_shop", ref: "proj4", name: "Shop", framework: "other", frappeApp: null, repoUrl: null });
  linked(shop, "p_shop");
  bench = makeBench("Shop/shop-bench");
  neglect();
  const line = async (cwd) => JSON.parse((await hook("SessionStart", cwd)).stdout).systemMessage ?? "";
  const said = await line(shop);
  assert.match(said, OPEN); assert.match(said, LEFT);
  assert.ok(said.includes(`phd link --all in ${bench}`), said);
  assert.equal(await line(shop), "", "once a day");
  assert.equal(await line(bench), "", "and the bench itself does not say it again");
});
