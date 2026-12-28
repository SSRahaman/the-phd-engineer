/**
 * `phd link --all`: a master folder with its services, or a bench, linked in one go (#card1610).
 *
 * Every test has a computer and a dashboard of its own. What matters most, in this order: nothing changes before the answer,
 * no password gets into a new repository, a second run changes nothing, and what a person has set stays.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { explain } from "../lib/api.mjs";
import { isNeverRead } from "../lib/codemap/engine/secrets.mjs";
import { runWorker } from "../lib/hooks.mjs";
import { tryLock } from "../lib/lock.mjs";
import { lockDir } from "../lib/paths.mjs";
import { planFolders, planGroup } from "../lib/services.mjs";
import { applySop } from "../lib/sop.mjs";
import { updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { CLI, cleanup, git, makeRepo, runCli, sandbox, talkToCli, writeTree } from "./helpers/fixtures.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });

async function computer(projects = []) {
  const fake = await startFakeDashboard({ projects });
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN });
  const at = (...rel) => path.join(box.root, ...rel);
  const run = (args, cwd) => runCli(["link", ...args], { env: box.env, cwd });
  const service = (rel, { files = { "package.json": "{}" }, address } = {}) => {
    const dir = makeRepo(at(rel), box.env, files);
    if (address) git(dir, box.env, "remote", "add", "origin", address);
    return dir;
  };
  return { fake, box, at, run, service, env: box.env, named: (name) => fake.projects.find((p) => p.name === name), linkOf: (rel) => JSON.parse(readFileSync(at(rel, ".phd.json"), "utf8")).project };
}

/** The example of the design: a backend, a website that has a project, an app without an address, and a folder without a repository. */
async function product() {
  const pc = await computer([{ id: "p_shop", ref: "proj7", name: "Shop website", framework: "nextjs", repoUrl: "https://github.com/demo-shop/website" }]);
  pc.service("My product/backend", { files: { "package.json": "{}", "src/orders.js": "export const orders = [];\n" }, address: "git@github.com:Demo-Work/backend.git" });
  pc.service("My product/website", { files: { "package.json": "{}", "src/page.js": "export const page = 1;\n" }, address: "https://github.com/demo-shop/website.git" });
  pc.service("My product/mobile app", { files: { "pubspec.yaml": "name: demo\n" } });
  writeTree(pc.at("My product"), { "desktop app/package.json": "{}", "desktop app/.env": "KEY=1", "docs/plan.md": "# Plan\n", ".env": "KEY=2" });
  return { ...pc, top: pc.at("My product") };
}

/** A bench with the passwords where Frappe keeps them. */
function bench(pc, own = ["sales_app"], rel = "sales-bench") {
  writeTree(pc.at(rel), {
    "Procfile": "web: bench serve\n", "sites/apps.txt": "frappe\n", "sites/common_site_config.json": '{"root_password":"made-up"}',
    "sites/shop.test/site_config.json": '{"db_password":"made-up"}', "env/lib/x.py": "", "logs/web.log": "", "config/redis.conf": "", "notes.txt": "mine",
    ".claude/settings.local.json": "{}", ".phd/other.txt": "x",
  });
  const app = (name, org) => { const dir = makeRepo(pc.at(rel, "apps", name), pc.env, { [`${name}/hooks.py`]: "", [`${name}/__init__.py`]: "", [`${name}/api.py`]: "import frappe\n" }); git(dir, pc.env, "remote", "add", "origin", `https://github.com/${org}/${name}.git`); };
  for (const name of ["frappe", "erpnext"]) app(name, "frappe");
  for (const name of own) app(name, "demo-work");
  return pc.at(rel);
}

/** Every file and folder below, with its bytes: "nothing changed" is two of these that are the same. */
function photo(dir, rel = "", out = {}) {
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const at = path.join(rel, e.name);
    if (e.isDirectory()) { out[`${at}/`] = ""; photo(dir, at, out); }
    else out[at] = e.isFile() ? readFileSync(path.join(dir, at), "latin1") : "a link";
  }
  return out;
}
const writes = (fake) => fake.requests.filter((q) => q.method !== "GET").map((q) => `${q.method} ${q.path}`);
const wouldAdd = (dir, env) => git(dir, env, "-c", "core.quotePath=false", "add", "-A", "-n").split("\n").map((l) => l.replace(/^add '(.*)'$/, "$1"));

test("the plan is shown first, and nothing changes before the answer", async () => {
  const { box, fake, run, top, env } = await product(), before = photo(box.root);
  const plan = [/My product holds 4 services\n/, /1  backend +a new project "My product backend" +github\.com\/Demo-Work\/backend/, /2  mobile app +a new project "My product mobile app" +no address on GitHub yet/,
    /3  website +goes to Shop website #proj7, by its Git address +github\.com\/demo-shop\/website/, /\n {7}desktop app +left out: it has no Git repository of its own/,
    /0  This folder +a new project "My product"\. It gets a Git repository that leaves out the services/, /The projects are connected, so Claude knows that they belong together/];

  const look = await run(["--all", "--check"], top);
  assert.equal(look.code, 0, look.stderr);
  for (const line of plan) assert.match(look.stdout, line);
  const nobody = await run(["--all"], top);
  assert.equal(nobody.code, 1, "a script must not take this for done");
  for (const line of plan) assert.match(nobody.stdout, line);
  assert.match(nobody.stderr, /phd link --all --yes/);
  for (const answers of [["n"], ["", "7", "what", "n"], ["1", "Other name", "2", "-", "n"]]) {
    const no = await talkToCli(["link", "--all"], { env, cwd: top, answers });
    assert.deepEqual([no.code, no.unasked], [0, 0], no.stdout + no.stderr);
    assert.match(no.stdout, /Nothing was changed\./);
  }
  assert.deepEqual(photo(box.root), before, "not a byte, in the folder or in the home folder");
  assert.deepEqual(writes(fake), []);
});

test("after yes each folder has its project, they are connected, and a second run changes nothing", async () => {
  const { box, fake, run, top, env, named, linkOf } = await product();
  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(fake.projects.map((p) => p.name), ["Shop website", "My product backend", "My product mobile app", "My product"]);
  assert.deepEqual([linkOf("My product/backend"), linkOf("My product/website"), linkOf("My product")], [named("My product backend").id, "p_shop", named("My product").id]);
  assert.equal(existsSync(path.join(top, "desktop app", ".phd.json")), false);
  assert.match(r.stdout, /Left out\n +desktop app: it has no Git repository of its own\. The Guide in the dashboard has the steps/);

  assert.equal(fake.groups.length, 1);
  assert.equal(fake.groups[0].name, "My product");
  assert.deepEqual(fake.projects.map((p) => [p.name, p.groupId === fake.groups[0].id, p.groupRole]), [["Shop website", true, "website"], ["My product backend", true, "backend"], ["My product mobile app", true, "mobile app"], ["My product", true, "master folder"]]);
  assert.equal(named("My product").framework, "other", "the folder around the services is not built on what is in them");

  // the new repository: no service, no key, and the search from here still finds the services
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md", "docs/plan.md"]);
  for (const rel of ["backend", "mobile app", "website", "desktop app"]) assert.ok(readFileSync(path.join(top, ".ignore"), "utf8").includes(`\n!/${rel}/\n`), rel);
  assert.equal(git(top, env, "rev-list", "--all"), "", "nothing is committed: that is for the person");

  // something to show in the dashboard for each of them, and the code of a service only in its own project
  for (const p of fake.projects) assert.ok(fake.index.has(p.id) && fake.git.has(p.id), p.name);
  const tree = (name) => JSON.stringify(fake.index.get(named(name).id).index.dirTree);
  assert.match(tree("My product backend"), /src/);
  assert.match(tree("My product"), /docs/);
  assert.doesNotMatch(tree("My product"), /backend|website|mobile/);

  const before = photo(box.root);
  fake.reset();
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /1  backend +is linked to My product backend #proj2[\s\S]*Everything else is linked already\. Nothing was changed\./);
  assert.deepEqual(writes(fake), []);
  assert.deepEqual(photo(box.root), before);
});

test("a run that is cut off at any moment is finished by the next one", { timeout: 240_000 }, async () => {
  const pattern = await computer();
  pattern.service("Shop/api", { address: "https://github.com/demo-work/api.git" });
  pattern.service("Shop/web");
  /** One computer like the pattern. `cutAt`: the write at which the program is killed. */
  const world = async (cutAt, when) => {
    const pc = await computer(), top = pc.at("Shop");
    cpSync(pattern.at("Shop"), top, { recursive: true });
    let n = 0;
    const ended = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, "link", "--all", "--yes"], { env: pc.env, cwd: top, stdio: "ignore" });
      pc.fake.onWrite = (entry, at) => {
        if (at === "before") entry.n = ++n;
        if (entry.n !== cutAt || at !== when) return null;
        child.kill("SIGKILL");
        return "cut";
      };
      child.on("close", (code, signal) => resolve(signal ?? code));
    });
    pc.fake.onWrite = null;
    return { ...pc, top, n, ended };
  };
  const whole = await world(0);
  assert.equal(whole.ended, 0);
  assert.ok(whole.n >= 18, `${whole.n} writes`);

  const cases = Array.from({ length: whole.n }, (_, i) => [[i + 1, "before"], [i + 1, "after"]]).flat();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let c = cases.shift(); c; c = cases.shift()) {
      const [n, when] = c, { fake, run, top, env, ended, linkOf } = await world(n, when), at = `cut ${when} write ${n}`;
      assert.equal(ended, "SIGKILL", at);
      const again = await run(["--all", "--yes"], top);
      assert.equal(again.code, 0, `${at}\n${again.stdout}${again.stderr}`);
      assert.deepEqual(fake.projects.map((p) => p.name).sort(), ["Shop", "Shop api", "Shop web"], at);
      assert.equal(fake.groups.length, 1, `${at}: one group`);
      assert.deepEqual(fake.projects.map((p) => [p.name, p.groupId, p.groupRole]).sort(), [["Shop", fake.groups[0].id, "master folder"], ["Shop api", fake.groups[0].id, "api"], ["Shop web", fake.groups[0].id, "web"]].sort(), at);
      assert.equal(new Set(["Shop", "Shop/api", "Shop/web"].map(linkOf)).size, 3, at);
      for (const p of fake.projects) assert.ok(fake.index.has(p.id) && fake.git.has(p.id), `${at}: ${p.name} has something to show`);
      assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"], at);
      assert.equal(readFileSync(path.join(top, ".gitignore"), "utf8").match(/^\/api\/$/gm).length, 1, `${at}: each line once`);
      fake.reset();
      assert.match((await run(["--all", "--yes"], top)).stdout, /Nothing was changed/, at);
      assert.deepEqual(writes(fake), [], at);
    }
  }));
});

test("a bench with more apps than its list has room for: the plan says how many there are", async () => {
  const pc = await computer(), top = bench(pc, []);
  for (let i = 0; i < 80; i++) writeTree(path.join(top, "apps", `z${i}`), { [`z${i}/__init__.py`]: "", [`z${i}/hooks.py`]: "" });
  const { stdout } = await pc.run(["--all", "--check"], top);
  assert.match(stdout, /sales-bench is a Frappe bench with 82 apps\n/);
  assert.match(stdout, /\n {2}80 of 82 apps are named, the most that PhD Engineer keeps of one bench\.\n/);
});

test("a run that is cut off between the files and git init is finished too, and each line is there once", async () => {
  const { leaveOut, makeRepository } = await import("../lib/masterRepo.mjs");
  const folders = ["backend", "website", "mobile app", "desktop app"];
  const leaveOutNow = (top) => leaveOut(top, { folders });
  const states = {
    ".ignore alone": async (top) => { await leaveOutNow(top); rmSync(path.join(top, ".gitignore")); },
    "both files, no repository": (top) => leaveOutNow(top),
    "a repository, and no project yet": async (top) => { await leaveOutNow(top); await makeRepository(top); },
  };
  for (const [state, reach] of Object.entries(states)) {
    const { run, top, env } = await product();
    await reach(top);
    const r = await run(["--all", "--yes"], top);
    assert.equal(r.code, 0, `${state}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md", "docs/plan.md"], state);
    for (const [file, line] of [[".gitignore", "/backend/"], [".gitignore", "*.pem"], [".ignore", "!/backend/"]]) assert.equal(readFileSync(path.join(top, file), "utf8").split("\n").filter((l) => l === line).length, 1, `${state}: ${line}`);
    assert.match((await run(["--all", "--yes"], top)).stdout, /Everything (else )?is linked already/, state);
  }
  const pc = await computer(), top = bench(pc);
  await leaveOut(top, { bench: true });
  assert.equal((await pc.run(["--all", "--yes"], top)).code, 0);
  assert.equal(readFileSync(path.join(top, ".gitignore"), "utf8").match(/^\/\*$/gm).length, 1);
  assert.deepEqual(wouldAdd(top, pc.env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
});

test("Ctrl+C in the middle says how far it came, and the next run does the rest", async () => {
  const { fake, run, top, env } = await product();
  const child = spawn(process.execPath, [CLI, "link", "--all", "--yes"], { env, cwd: top });
  let out = "";
  const code = await new Promise((resolve) => {
    child.stdout.on("data", (d) => { out += d; if (/✓ backend/.test(out)) child.kill("SIGINT"); });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", resolve);
  });
  assert.equal(code, 130, out);
  assert.match(out, /○ Stopped after 1 of 4 folders\. Run phd link --all again to go on from there\./);
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual([fake.projects.length, fake.groups.length], [4, 1]);
});

test("a bench is one project, and only the files of PhD Engineer get into its repository", async () => {
  const pc = await computer(), { fake, run, env, named, linkOf } = pc, top = bench(pc);
  let r = await run(["--all", "--yes"], path.join(top, "sites", "shop.test"));      // anywhere in the bench
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /sales-bench is a Frappe bench with 1 app of your own/);
  assert.match(r.stdout, /sales_app +a part of this bench's project +github\.com\/demo-work\/sales_app/);
  assert.match(r.stdout, /frappe and erpnext come from Frappe and stay as they are\./);
  assert.match(r.stdout, /Next\n +All apps in one table[^\n]*\n +The GitHub account of an app[^\n]*\n +Start Claude Code[^\n]*\n\n?$/, "no Commit: this repository has no address");
  assert.match(r.stdout, /0  This folder +a new project "sales-bench"\. It gets a Git repository that leaves out everything except the files of PhD Engineer/);
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
  assert.deepEqual(fake.projects.map((p) => p.name), ["sales-bench"], "no project for an app");
  assert.equal(fake.groups.length, 0);
  assert.equal(linkOf("sales-bench"), named("sales-bench").id);
  assert.deepEqual([named("sales-bench").framework, named("sales-bench").benchPath, named("sales-bench").frappeApp], ["frappe", top, "sales_app"]);
  assert.equal(fake.index.get(named("sales-bench").id).root, path.join(top, "apps", "sales_app"), "the one app of one's own is the project app");
  assert.deepEqual(fake.git.get(named("sales-bench").id).at(-1).repos.map((g) => g.app), ["sales_app", "erpnext", "frappe"]);

  // what PhD Engineer keeps for a bench is in, and a key beside it is not
  writeTree(top, { ".claude/memory/MEMORY.md": "x", ".claude/skills/one/SKILL.md": "x", ".claude/skills/one/.env": "KEY=1", ".claude/CLAUDE.md": "x", "phd documentation/dev documentation/a.md": "x", "phd documentation/server.pem": "x" });
  assert.deepEqual(wouldAdd(top, env), [".claude/CLAUDE.md", ".claude/memory/MEMORY.md", ".claude/skills/one/SKILL.md", ".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md", "phd documentation/dev documentation/a.md"]);

  fake.reset();
  r = await run(["--all", "--yes"], top);
  assert.match(r.stdout, /Everything (else )?is linked already/);
  assert.deepEqual(writes(fake), []);
});

test("a bench with a .gitignore of its own keeps every line, and its passwords stay out", async () => {
  const pc = await computer(), { run, env } = pc, top = bench(pc), mine = "# mine\r\n*.log\n!sites/\n!sites/common_site_config.json";
  writeFileSync(path.join(top, ".gitignore"), mine);
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(readFileSync(path.join(top, ".gitignore"), "utf8").startsWith(`${mine}\n`));
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
});

const PAGE_13 = "\n/apps/\n/sites/\n/env/\n/logs/\n/config/\n";      // the lines of the user page until 27 December 2026
/** A removed site, as `bench drop-site` leaves it. */
const dropSite = (top, folder = "archived/sites") => writeTree(path.join(top, folder, "old.test"), { "site_config.json": '{"db_password":"made-up"}', "private/backups/1-old_test-database.sql.gz": "everything" });
const ignoreOf = (top) => readFileSync(path.join(top, ".gitignore"), "utf8");

test("a bench that was linked with the older lines gets the ones that let in only the files of PhD Engineer", async () => {
  const pc = await computer(), { run, env, fake } = pc, top = bench(pc);
  writeFileSync(path.join(top, ".gitignore"), PAGE_13);
  git(top, env, "init", "-q");
  assert.equal((await run(["--create", "My bench"], top)).code, 0);
  dropSite(top); writeTree(top, { "flow-server/package.json": "{}" });
  assert.ok(wouldAdd(top, env).some((f) => /archived.*database/.test(f)), "this is what those lines did");
  const before = photo(top);
  let r = await run(["--all", "--check"], top);
  assert.match(r.stdout, /This folder +is linked to My bench #proj1\. Its \.gitignore gets lines that let in only the files of PhD Engineer\n/);
  assert.match(r.stdout, /Git would keep more than that today\. A site that you remove goes to the folder archived, with its password and a copy of its database\./);
  assert.deepEqual(photo(top), before);

  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ This folder +My bench #proj1 · \.gitignore lets in only the files of PhD Engineer/);
  assert.ok(ignoreOf(top).startsWith(PAGE_13), "nothing of it is taken away");
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
  fake.reset();
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything is linked already/);
  assert.deepEqual(writes(fake), []);

  writeFileSync(path.join(top, ".gitignore"), `${ignoreOf(top)}!/flow-server/\n`);
  const mine = ignoreOf(top);
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything is linked already/, "what is opened below our lines was opened on purpose");
  assert.equal(ignoreOf(top), mine);
});

test("a bench whose own .gitignore leaves out enough keeps it as it is", async () => {
  for (const mine of ["/*\n!/.gitignore\n!/.phd.json\n!/.phd/\n!/CLAUDE.md\n!/.claude/\n!/phd documentation/\n", "/apps\nsites/\narchived*/\nflow-server/\n"]) {
    const pc = await computer(), top = bench(pc);
    writeFileSync(path.join(top, ".gitignore"), mine);
    git(top, pc.env, "init", "-q");
    const r = await pc.run(["--all", "--yes"], top);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /\.gitignore gets|password/i);
    assert.equal(ignoreOf(top), mine);
  }
});

test("passwords that are in the repository of a bench already are named with the way out, and phd takes nothing out", async () => {
  const pc = await computer(), { run, env } = pc, top = bench(pc);
  writeFileSync(path.join(top, ".gitignore"), PAGE_13);
  git(top, env, "init", "-q"); dropSite(top); dropSite(top, "archived_sites"); git(top, env, "add", "-A"); git(top, env, "commit", "-q", "-m", "x");
  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const said = /! Passwords of this bench are in its Git repository already, such as archived\/sites\/old\.test\/[^\n]+\.\n +Run git rm -r --cached archived archived_sites and commit\. The files stay on this computer\.\n +Older versions in Git still hold them: if you sent this repository to GitHub, change those passwords\./;
  assert.match(r.stdout, said);
  assert.match((await run(["--all", "--check"], top)).stdout, said, "until somebody does it");
  assert.match(git(top, env, "ls-files", "archived"), /site_config\.json/);
  git(top, env, "rm", "-r", "-q", "--cached", "archived", "archived_sites");
  r = await run(["--all", "--check"], top);
  assert.doesNotMatch(r.stdout, /password/i);
  assert.ok(existsSync(path.join(top, "archived/sites/old.test/site_config.json")));
});

test("a bench whose framework is a link to another folder is a bench too, and its passwords stay out", async () => {
  const pc = await computer(), top = bench(pc);
  cpSync(path.join(top, "apps", "frappe"), pc.at("sources/frappe"), { recursive: true });
  rmSync(path.join(top, "apps", "frappe"), { recursive: true });
  symlinkSync(pc.at("sources/frappe"), path.join(top, "apps", "frappe"));      // bench get-app --soft-link
  const r = await pc.run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /sales-bench is a Frappe bench with 1 app of your own/);
  assert.deepEqual(pc.fake.projects.map((p) => p.name), ["sales-bench"], "no project for an app");
  assert.deepEqual(wouldAdd(top, pc.env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
});

test("an app that is a link to another folder is named, with what to do", async () => {
  const pc = await computer(), top = bench(pc), tools = pc.service("sources/hr_tools", { files: { "hr_tools/hooks.py": "" } });
  symlinkSync(tools, path.join(top, "apps", "hr_tools"));
  const r = await pc.run(["--all", "--check"], top);
  assert.match(r.stdout, /apps\/hr_tools +left out: a link to a folder somewhere else\. Move the folder itself into apps, then run phd link --all here again\n/);
});

/** A product as people have it: the backend is an app of a bench, and a phone app stands in front of it (#card1669). */
async function phoneAndBench(own = ["shop_api"], rel = "Shop/shop-bench") {
  const pc = await computer(), top = bench(pc, own, rel);
  pc.service("Shop/mobile", { files: { "pubspec.yaml": "name: shop\n" }, address: "https://github.com/demo-work/mobile.git" });
  return { ...pc, top, shop: pc.at("Shop") };
}

test("a bench in the folder of a product is a service like the others: one question, and its passwords stay out", async () => {
  const pc = await phoneAndBench(), { run, fake, env, named, top, shop, linkOf } = pc, before = photo(pc.box.root);
  let r = await run(["--all", "--check"], shop);
  assert.match(r.stdout, /Shop holds 2 services\n/);
  assert.match(r.stdout, /2  shop-bench +a new project "shop-bench"\. It is a Frappe bench with shop_api\. It gets a Git repository that leaves out everything except the files of PhD Engineer\n/);
  assert.match(r.stdout, /0  This folder +a new project "Shop"\. It gets a Git repository that leaves out the services\n/);
  assert.match(r.stdout, /shop-bench: shop_api becomes the project app: the pull requests and the code index are its own\./);
  assert.match(r.stdout, /frappe and erpnext come from Frappe and stay as they are\./);
  assert.deepEqual([photo(pc.box.root), writes(fake)], [before, []], "only a look");

  r = await run(["--all", "--yes"], shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ shop-bench +shop-bench #proj2 · new project · new Git repository\n/);
  assert.match(r.stdout, new RegExp(`The apps of shop-bench +${fake.url}/projects/${named("shop-bench").id}  under Code, Frappe\n`));
  assert.match(r.stdout, /Commit +the new files in each folder but shop-bench, such as/);
  assert.deepEqual(fake.projects.map((p) => p.name), ["mobile", "shop-bench", "Shop"].map((n, i) => (i ? n : "Shop mobile")));
  assert.deepEqual([named("shop-bench").framework, named("shop-bench").benchPath, named("shop-bench").frappeApp], ["frappe", top, "shop_api"]);
  assert.deepEqual(fake.projects.map((p) => [p.groupId === fake.groups[0].id, p.groupRole, p.groupAppRef ?? null]), [[true, "mobile", null], [true, "shop-bench", "shop_api"], [true, "master folder", null]], "the group names the app, so the phone app hears of its folder");
  assert.equal(linkOf("Shop/shop-bench"), named("shop-bench").id);
  assert.equal(fake.index.get(named("shop-bench").id).root, path.join(top, "apps", "shop_api"));
  assert.deepEqual(fake.git.get(named("shop-bench").id).at(-1).repos.map((g) => g.app), ["shop_api", "erpnext", "frappe"]);
  // no password gets into either repository, and the index of the product has nothing of the bench
  for (const dir of [top, shop]) assert.deepEqual(wouldAdd(dir, env).filter((f) => /site|archived|env|\.claude\/settings/.test(f)), [], dir);
  assert.deepEqual(wouldAdd(shop, env).filter((f) => /bench|mobile/.test(f)), []);
  assert.doesNotMatch(JSON.stringify(fake.index.get(named("Shop").id).index), /shop_api|shop-bench/);

  const all = photo(shop);
  fake.reset();
  r = await run(["--all"], shop);
  assert.match(r.stdout, /shop-bench +is linked to shop-bench #proj2\. It is a Frappe bench with shop_api\n/);
  assert.match(r.stdout, /Everything is linked already\. Nothing was changed\./);
  assert.deepEqual([photo(shop), writes(fake)], [all, []]);
  r = await run(["--all"], path.join(top, "apps", "shop_api"));
  assert.match(r.stdout, /shop-bench is a Frappe bench with 1 app of your own[\s\S]*Everything is linked already/, "and in the bench the command is about the bench");
});

test("a bench with several apps of one's own: the question names them, and Return leaves the whole bench", async () => {
  for (const [answer, app] of [["2", "shop_reports"], ["", null]]) {
    const { env, shop, named, fake } = await phoneAndBench(["shop_api", "shop_reports"]);
    const r = await talkToCli(["link", "--all"], { env, cwd: shop, answers: ["y", answer] });
    assert.deepEqual([r.code, r.unasked], [0, 0], r.stdout + r.stderr);
    assert.match(r.stdout.replace(/\s+/g, " "), /It is a Frappe bench with shop_api and shop_reports\. It gets/);
    assert.match(r.stdout, /Which app of shop-bench do you work on most\?[\s\S]*1  shop_api\n +2  shop_reports\n/);
    assert.deepEqual([named("shop-bench").frappeApp, named("shop-bench").groupAppRef ?? null], [app, app]);
    assert.equal(fake.index.get(named("shop-bench").id).root, app ? path.join(shop, "shop-bench", "apps", app) : path.join(shop, "shop-bench"));
  }
  const { env, shop, box, fake } = await phoneAndBench(["shop_api", "shop_reports"]), before = photo(box.root);
  const stopped = await talkToCli(["link", "--all"], { env, cwd: shop, answers: ["y", null] });
  assert.match(stopped.stderr, /Nothing was changed/);
  assert.deepEqual([photo(box.root), writes(fake)], [before, []]);
});

test("a bench that is linked already, with or without a group, keeps its project and gets what is missing", async () => {
  const { run, fake, named, top, shop } = await phoneAndBench();
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  const { id } = named("shop-bench");
  fake.reset();
  let r = await run(["--all", "--yes"], shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /shop-bench +is linked to shop-bench #proj1\. It is a Frappe bench with shop_api\n/);
  assert.deepEqual([named("shop-bench").id, named("shop-bench").groupRole, named("shop-bench").groupAppRef], [id, "shop-bench", "shop_api"]);
  assert.deepEqual(writes(fake).filter((w) => w.includes(id)), [`PATCH /api/projects/${id}`], "it is connected, and nothing is sent twice");
  // The others come into the group it is in, and what a person has set there stays.
  const other = await phoneAndBench();
  assert.equal((await other.run(["--all", "--yes"], other.top)).code, 0);
  other.fake.groups.push({ id: "g_own", ref: "grp1", name: "Head office" });
  Object.assign(other.named("shop-bench"), { groupId: "g_own", groupRole: "backend" });
  r = await other.run(["--all", "--yes"], other.shop);
  assert.match(r.stdout, /The projects are connected in the group Head office/);
  assert.deepEqual([other.named("shop-bench").groupId, other.named("shop-bench").groupRole, other.named("shop-bench").groupAppRef ?? null], ["g_own", "backend", null]);
});

test("the project app of a bench did not get through: the next run sets it, and the group names it too", async () => {
  const { run, fake, named, shop } = await phoneAndBench();
  fake.failNext.push({ match: /PATCH .*\/projects\//, status: 500, times: 1 });
  let r = await run(["--all", "--yes"], shop);
  assert.notEqual(r.code, 0);
  assert.deepEqual([!!named("shop-bench").groupId, named("shop-bench").frappeApp ?? null, named("shop-bench").groupAppRef ?? null], [true, null, null]);
  r = await run(["--all", "--yes"], shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual([named("shop-bench").frappeApp, named("shop-bench").groupAppRef], ["shop_api", "shop_api"]);
});

test("a bench with a repository made by hand is closed by the same run, before anything else happens to it", async () => {
  const { run, env, fake, top, shop } = await phoneAndBench(), mine = `${PAGE_13}# mine\n`;
  writeFileSync(path.join(top, ".gitignore"), mine);
  git(top, env, "init", "-q"); dropSite(top);
  assert.ok(wouldAdd(top, env).some((f) => /archived.*database/.test(f)), "this is what those lines did");
  let r = await run(["--all", "--check"], shop);
  assert.match(r.stdout, /shop-bench +a new project "shop-bench"\. It is a Frappe bench with shop_api\. Its \.gitignore gets lines that let in only the files of PhD Engineer\n/);
  assert.match(r.stdout, /shop-bench: Git would keep more than that today\. A site that you remove goes to the folder archived/);
  // the first request that changes something finds it closed
  let first = null;
  fake.onWrite = (entry, when) => { if (when === "before" && /projects$/.test(entry.path) && entry.body.name === "shop-bench") first = wouldAdd(top, env); };
  r = await run(["--all", "--yes"], shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ shop-bench +shop-bench #proj2 · new project · \.gitignore lets in only the files of PhD Engineer\n/);
  assert.deepEqual(first.filter((f) => /site|archived|flow-server/.test(f)), []);
  assert.ok(readFileSync(path.join(top, ".gitignore"), "utf8").startsWith(mine));
});

test("passwords of a bench that are in Git already are named, in its own repository and in the one of the product", async () => {
  const own = await phoneAndBench();
  git(own.top, own.env, "init", "-q"); git(own.top, own.env, "add", "sites"); git(own.top, own.env, "commit", "-qm", "all");
  assert.match((await own.run(["--all", "--check"], own.shop)).stdout, /! shop-bench: Passwords of this bench are in its Git repository already, such as sites\/common_site_config\.json\.\n +Run git rm -r --cached sites in that folder and commit\./);
  const around = await phoneAndBench();
  git(around.shop, around.env, "init", "-q"); git(around.shop, around.env, "add", "shop-bench/sites"); git(around.shop, around.env, "commit", "-qm", "all");
  const r = await around.run(["--all", "--yes"], around.shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /! shop-bench: passwords of this bench are in the Git repository of this folder already, such as sites\/common_site_config\.json\.\n +Run git rm -r --cached shop-bench\/sites and commit\./);
  git(around.shop, around.env, "rm", "-rq", "--cached", "shop-bench/sites");      // the command works as it is written
  assert.deepEqual(wouldAdd(around.shop, around.env).filter((f) => /bench/.test(f)), []);
});

test("two benches, and one that lies deeper, are services too, and a run that is cut off between them goes on", async () => {
  const { run, env, fake, named, shop, at } = await phoneAndBench(["shop_api"], "Shop/server/shop-bench"), second = bench({ env, at }, ["stock_app"], "Shop/office-bench");
  // the connection ends when the project of the second bench is made
  let cut = false;
  fake.onWrite = (entry, when) => { if (!cut && when === "before" && entry.body?.name === "shop-bench") { cut = true; return "cut"; } };
  let r = await run(["--all", "--yes"], shop);
  assert.notEqual(r.code, 0);
  fake.onWrite = null;
  r = await run(["--all", "--yes"], shop);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(Object.fromEntries(fake.projects.map((p) => [p.name, p.groupId === fake.groups[0].id && (p.groupAppRef ?? true)])), { Shop: true, "Shop mobile": true, "Shop office-bench": "stock_app", "shop-bench": "shop_api" });
  assert.equal(fake.groups.length, 1);
  for (const dir of [shop, second, path.join(shop, "server", "shop-bench")]) assert.deepEqual(wouldAdd(dir, env).filter((f) => /site|archived/.test(f)), [], dir);
  assert.equal(named("shop-bench").benchPath, path.join(shop, "server", "shop-bench"));
  assert.match((await run(["--all"], shop)).stdout, /Everything is linked already/);
});

test("a bench that is left out stays as it is, and out of the repository of the product", async () => {
  const { env, fake, top, shop } = await phoneAndBench(), before = photo(top);
  const r = await talkToCli(["link", "--all"], { env, cwd: shop, answers: ["2", "-", "y"] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /shop-bench +left out: as you chose, for this time\n/);
  assert.deepEqual(photo(top), before);
  assert.deepEqual(fake.projects.map((p) => p.name), ["Shop mobile", "Shop"]);
  assert.deepEqual(wouldAdd(shop, env).filter((f) => /bench/.test(f)), []);
});

test("what is left over, skipped or a link in a bench is named with its place, and an app with a project of its own keeps it", async () => {
  const { run, env, fake, top, shop, service } = await phoneAndBench(["shop_api", "shop_reports", "stock_app"]);
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  assert.equal((await run(["--create", "Stock"], path.join(top, "apps", "stock_app"))).code, 0);
  cpSync(path.join(top, ".phd.json"), path.join(top, "apps", "shop_reports", ".phd.json"));
  symlinkSync(service("elsewhere/hr_tools", { files: { "hr_tools/hooks.py": "" } }), path.join(top, "apps", "hr_tools"));
  writeTree(top, { "sites/excluded_apps.txt": "shop_api\n" });
  const { stdout } = await run(["--all", "--check"], shop);
  assert.match(stdout, /! shop-bench: shop_reports: its own \.phd\.json is left over from an older phd\.[^\n]*\n +Run phd link --unlink in the folder shop-bench\/apps\/shop_reports, then phd link --all here again\./);
  assert.match(stdout, /! shop-bench: bench update skips shop_api\.[^\n]*\n +To update it again, run bench include-app shop_api in that folder\n/);
  assert.match(stdout, /shop-bench\/apps\/hr_tools +left out: a link to a folder somewhere else\. Move the folder itself into apps/);
  assert.match(stdout, /shop-bench: stock_app has a project of its own, Stock #proj2\./);
  assert.equal(fake.projects.length, 2);
  fake.projects = fake.projects.filter((p) => p.name !== "Stock");      // it is in the Bin
  assert.match((await run(["--all", "--check"], shop)).stdout, /shop-bench: stock_app is left out: its \.phd\.json names a project that is not in this dashboard\./);
});

test("a folder that holds nothing but one bench is no product, and beside a folder without a repository it is one", async () => {
  const pc = await computer();
  bench(pc, ["sales_app"], "Work/sales-bench");
  const alone = await pc.run(["--all"], pc.at("Work"));
  assert.match(alone.stderr, /Only sales-bench in this folder can be linked, and that is a Frappe bench\n +fix: run phd link --all in sales-bench/);
  writeTree(pc.at("Work"), { "mobile/pubspec.yaml": "name: shop\n" });
  const { stdout } = await pc.run(["--all", "--check"], pc.at("Work"));
  assert.match(stdout, /1  sales-bench +a new project "Work sales-bench"\. It is a Frappe bench with sales_app\./);
  assert.match(stdout, /mobile +left out: it has no Git repository of its own/);
});

test("an app that bench update skips is named, once it has an address", async () => {
  const pc = await computer(), top = bench(pc, ["sales_app", "stock_app"]);
  makeRepo(path.join(top, "apps", "new_app"), pc.env, { "new_app/hooks.py": "", "new_app/__init__.py": "" });
  writeTree(top, { "sites/excluded_apps.txt": "sales_app\r\nnew_app\n" });
  const r = await pc.run(["--all", "--check"], top);
  assert.match(r.stdout, /! bench update skips sales_app\. It is in sites\/excluded_apps\.txt, where bench puts an app that has no address\.\n +To update it again, run bench include-app sales_app\n/);
  assert.doesNotMatch(r.stdout, /skips (new|stock)_app/);
});

test("phd link in an app whose bench is linked stops, and an app that took the place of its bench gives it back", async () => {
  const pc = await computer(), { run, env, fake, named } = pc, top = bench(pc, ["sales_app", "stock_app"]), app = path.join(top, "apps", "stock_app");
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  const { id } = named("sales-bench"), before = photo(top);
  fake.reset();
  for (const args of [[], ["--project", "sales-bench"]]) {
    const r = await run(args, app);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /This app belongs to the bench sales-bench #proj1, which is linked\. There is nothing to do here\.\n +For a project of its own: +phd link --create "Stock app"\n/);
  }
  const inSites = await run(["--create", "Shop"], path.join(top, "sites", "shop.test"));
  assert.equal(inSites.code, 1);
  assert.match(inSites.stderr, /shop\.test is a part of the bench .*, which is linked to sales-bench #proj1\. Nothing was changed/);
  assert.doesNotMatch(inSites.stderr, /git init/, "in this folder that would put the passwords into Git");
  assert.match(inSites.stderr, /fix: only an app can have a project of its own\./);
  assert.deepEqual(writes(fake), []);
  assert.deepEqual(photo(top), before);

  // what phd 0.3.6 and older did there
  writeFileSync(path.join(app, ".phd.json"), JSON.stringify({ project: id, url: fake.url }));
  updateState((s) => { s.links[app] = { projectId: id, url: fake.url, posted: true }; }, env);
  applySop(app, id, { sopMarkdown: "<!-- Managed by the PhD Engineer dashboard (phd). -->\n# The rules of the bench", sopHash: "h" }, env);
  assert.match(git(app, env, "status", "--short"), /\.phd\.json[\s\S]*CLAUDE\.md/);
  let r = await run(["--all", "--check"], top);
  assert.match(r.stdout, /stock_app +a part of this bench's project/);
  assert.match(r.stdout, /! stock_app: its own \.phd\.json is left over from an older phd\. Nothing needs it, and such a file can stop bench update\.\n +Run phd link --unlink in the folder apps\/stock_app, then phd link --all here again\./);
  r = await run([], app);
  assert.match(r.stdout, /Its own \.phd\.json is left over from an older phd, and nothing needs it\.\n +To take it away: +phd link --unlink\n/);
  assert.deepEqual(writes(fake), []);
  r = await run(["--unlink"], app);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /What phd wrote into this app is gone, and the bench has its place back\n +Now run phd link --all in .*sales-bench\. It sends the report of the whole bench again/);
  assert.equal(git(app, env, "status", "--short"), "", "bench update stops at a file that is not committed");
  assert.equal(fake.requests.at(-1).body.path, top, "the bench has its place in Devices back");
  fake.reset();
  r = await run(["--all", "--yes"], top);
  assert.ok([`PUT /api/projects/${id}/git/snapshot`, `PUT /api/projects/${id}/index`].every((w) => writes(fake).includes(w)), writes(fake).join());
  fake.reset();
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything is linked already/);
  assert.deepEqual(writes(fake), []);

  // a project of its own is still one command away, and the bench keeps its own
  assert.equal((await run(["--create", "Stock app"], app)).code, 0);
  assert.match((await run([], app)).stdout, /Stock app #proj2/);
  assert.match((await run(["--all", "--check"], top)).stdout, /stock_app +has a project of its own, Stock app #proj2/);
});

test("an app without a repository is told to make one, and then the same command gives it a project of its own", async () => {
  const pc = await computer(), { run, env, linkOf, named } = pc, top = bench(pc), app = path.join(top, "apps", "new_app");
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  writeTree(app, { "new_app/hooks.py": "" });
  for (const where of [app, path.join(app, "new_app")]) {
    const r = await run(["--create", "New app"], where);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /new_app is a part of the bench .*Nothing was changed\n +fix: make apps\/new_app a repository first \(git init in that folder\)\. Then run the same command there\n/);
  }
  makeRepo(app, env, {});
  assert.equal((await run(["--create", "New app"], app)).code, 0);
  assert.equal(linkOf("sales-bench/apps/new_app"), named("New app").id);
  assert.equal(linkOf("sales-bench"), named("sales-bench").id);
});

test("a bench with two apps of one's own asks which one, and Return leaves it open", async () => {
  for (const [answer, app] of [["2", "stock_app"], ["", null]]) {
    const pc = await computer(), top = bench(pc, ["sales_app", "stock_app"]);
    const r = await talkToCli(["link", "--all"], { env: pc.env, cwd: top, answers: ["y", ...(answer ? ["9", answer] : [answer])] });
    assert.deepEqual([r.code, r.unasked], [0, 0], r.stdout + r.stderr);
    assert.match(r.stdout, /Which app do you work on most\?[\s\S]*1  sales_app\n +2  stock_app/);
    assert.equal(pc.fake.projects[0].frappeApp ?? null, app);
    pc.fake.reset();
    assert.match((await pc.run(["--all", "--yes"], top)).stdout, /Everything (else )?is linked already/, "it does not ask twice");
    assert.deepEqual(writes(pc.fake), []);
  }
});

test("Ctrl+C or Ctrl+D at the question about the app changes nothing: only Return leaves it open", async () => {
  const pc = await computer(), top = bench(pc, ["sales_app", "stock_app"]), before = photo(pc.box.root);
  const r = await talkToCli(["link", "--all"], { env: pc.env, cwd: top, answers: ["y", null] });
  assert.match(r.stdout, /Return to leave it open: $/);
  assert.deepEqual([r.code, r.stderr], [130, "\n  ○ Nothing was changed.\n\n"]);
  assert.deepEqual(writes(pc.fake), []);
  assert.deepEqual(photo(pc.box.root), before);
});

test("an app that came later, got an address or went away is news for the dashboard, and only once", async () => {
  const pc = await computer(), { run, env, fake, named } = pc, top = bench(pc), apps = () => fake.facets.get(`${named("sales-bench").id}:frappe`).data.apps.map((a) => `${a.name} ${a.remoteUrl}`);
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  const again = async (what, seen) => {
    let r = await run(["--all", "--yes"], top);
    assert.deepEqual([r.code, /linked already/.test(r.stdout)], [0, false], `${what}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(apps(), ["frappe https://github.com/frappe/frappe.git", "erpnext https://github.com/frappe/erpnext.git", ...seen], what);
    assert.deepEqual(fake.git.get(named("sales-bench").id).at(-1).repos.map((g) => g.app), ["sales_app", "erpnext", "frappe", ...seen.slice(0, -1).map((a) => a.split(" ")[0])], what);
    fake.reset();
    r = await run(["--all", "--yes"], top);
    assert.match(r.stdout, /Everything is linked already/, what);
    assert.deepEqual(writes(fake), [], what);
  };
  const sales = "sales_app https://github.com/demo-work/sales_app.git", made = makeRepo(path.join(top, "apps", "repair_app"), env, { "repair_app/hooks.py": "" });      // as `bench new-app` does
  await again("a new app", ["repair_app null", sales]);
  git(made, env, "remote", "add", "origin", "https://github.com/demo-shop/repair_app.git");
  fake.failNext = [{ match: /^PUT .*\/git\/snapshot$/, times: 1, status: 400, body: { error: "made-up trouble" } }];
  assert.match((await run(["--all", "--yes"], top)).stdout, /the state of Git was not sent/);      // and the next run does it
  await again("its address", ["repair_app https://github.com/demo-shop/repair_app.git", sales]);
  renameSync(made, pc.at("repair_app"));      // `bench remove-app` puts it into `archived`
  await again("it is gone", [sales]);
});

test("an app with a project of its own stays with it", async () => {
  const pc = await computer(), { fake, run, linkOf, named } = pc, top = bench(pc, ["sales_app", "stock_app"]);
  assert.equal((await run(["--create", "Stock"], path.join(top, "apps", "stock_app"))).code, 0);
  const stock = { ...named("Stock") }, r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /stock_app +has a project of its own, Stock #proj1/);
  assert.equal(linkOf("sales-bench/apps/stock_app"), stock.id);
  assert.deepEqual(named("Stock"), stock);
  assert.equal(named("sales-bench").frappeApp, "sales_app", "the other one is the bench's");
});

test("a master folder that is a repository already gets only the lines that are missing", async () => {
  const pc = await computer(), { fake, run, env, service, named } = pc;
  const library = service("library"), top = service("Shop", { files: { "README.md": "# Shop\n", ".gitignore": "# mine\n/api/" }, address: "https://github.com/demo-work/shop.git" });
  service("Shop/api"); service("Shop/web");
  git(top, env, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "shared");
  let r = await run(["--all", "--check"], top);
  assert.match(r.stdout, /0  This folder +a new project "Shop"\. Its \.gitignore gets a line for web\. Its \.ignore gets a line for api, so that a search from here finds it +github\.com\/demo-work\/shop/);
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(path.join(top, ".gitignore"), "utf8"), "# mine\n/api/\n\n# Added by phd link --all: these folders have Git repositories of their own, or get them later.\n/web/\n");
  assert.ok(named("Shop shared"), "a submodule is a service too, and Git goes on keeping it");
  assert.match(git(top, env, "status", "--porcelain"), /^A. shared$/m);

  // a service that comes later gets its project and its line, and nothing else changes
  service("Shop/mobile");
  fake.reset();
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /mobile +a new project "Shop mobile"[\s\S]*0  This folder +is linked to Shop #proj\d\. Its \.gitignore gets a line for mobile/);
  assert.match(r.stdout, /connected in the group Shop/);
  assert.match(readFileSync(path.join(top, ".gitignore"), "utf8"), /own, or get them later\.\n\/web\/\n\n\/mobile\/\n$/);
  assert.equal(writes(fake).filter((w) => w === "POST /api/projects").length, 1);
  assert.equal(writes(fake).filter((w) => w.startsWith("PATCH")).length, 1, "only the new one is connected");
  assert.equal(fake.groups.length, 1);
});

test("phd link in a new service of a linked master folder never takes the project of the folder around it", async () => {
  const pc = await computer([{ id: "p_bot", ref: "proj1", name: "Bot", repoUrl: "https://github.com/demo-work/bot" }]), { fake, run, at, env, service, linkOf, named } = pc, top = at("Shop");
  service("Shop/api"); service("Shop/web");
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  const { id } = named("Shop"), placeOf = () => [...fake.devices.values()][0].paths[id], place = placeOf();

  // known by its address: its own project, as in any other folder
  const bot = service("Shop/bot", { address: "https://github.com/demo-work/bot.git" });
  let r = await run([], bot);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /→ Bot #proj1  \(matched by its git remote\)/);

  // not known: it is asked for, and the way on is named
  const admin = service("Shop/admin", { address: "https://github.com/demo-work/admin.git" }), before = photo(admin);
  fake.reset();
  r = await run([], admin);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /the dashboard does not know this folder yet\n +fix: phd link --all in .*Shop +this folder is in Shop #proj4\. That links every new folder in it, and connects them\n[\s\S]*phd link --create "admin"/);
  assert.deepEqual(photo(admin), before);
  r = await talkToCli(["link"], { env, cwd: admin, answers: ["n", "Office"] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /It is in Shop #proj4\. To link every new folder in it at once, and connect them, press Ctrl\+C and run phd link --all in .*Shop\n/);
  assert.equal(linkOf("Shop/admin"), named("Office").id);
  assert.equal(placeOf(), place, "the master folder keeps its place in Devices");

  // nor when somebody names it, or picks it from the list, where it is not
  const till = service("Shop/till");
  r = await run(["--project", "Shop"], till);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /Shop #proj4 is linked to .*Shop, the folder around this one\. A project has one folder on each computer\. Nothing was changed\n +fix: phd link --all in [\s\S]*phd link --create "<name>" +a project of its own for this folder\n +phd unlink in .*Shop +if the link of that folder is the wrong one/);
  for (const answers of [[null], ["n", null]]) {      // Ctrl+C, as the question advises, or Ctrl+D
    r = await talkToCli(["link"], { env, cwd: till, answers });
    assert.doesNotMatch(r.stdout, /\d\. Shop #proj4/);
    assert.deepEqual([r.code, r.stderr], [130, "\n  ○ Nothing was changed.\n\n"]);
  }
  assert.equal(named("till"), undefined);
  assert.equal(existsSync(path.join(till, ".phd.json")), false);
  assert.equal(placeOf(), place);
});

test("a service that took the project of the master folder gets its own, and the master folder its place back", async () => {
  /** What `phd link` of agent 0.3.6 and older did in a new service. */
  const world = async () => {
    const pc = await computer(), top = pc.at("Shop");
    pc.service("Shop/api"); pc.service("Shop/web");
    assert.equal((await pc.run(["--all", "--yes"], top)).code, 0);
    const { id } = pc.named("Shop"), bot = pc.service("Shop/bot", { address: "https://github.com/demo-work/bot.git" }), device = [...pc.fake.devices.values()][0];
    writeFileSync(path.join(bot, ".phd.json"), JSON.stringify({ project: id, url: pc.fake.url }));
    updateState((s) => { s.links[bot] = { projectId: id, url: pc.fake.url, posted: true }; }, pc.env);
    applySop(bot, id, { sopMarkdown: "# The rules", sopHash: "h" }, pc.env);
    device.paths[id] = bot;
    pc.fake.reset();
    return { ...pc, top, bot, id, placeOf: () => device.paths[id] };
  };
  const { run, top, bot, id, fake, linkOf, named, placeOf } = await world();
  assert.match((await run([], bot)).stderr, /Shop #proj\d is linked to .*Shop, the folder around this one/);
  let r = await run(["--all", "--check"], top);
  assert.match(r.stdout, /bot +a new project "Shop bot"/);
  assert.match(r.stdout, /! bot: its \.phd\.json names the project of this folder, and takes its place in the dashboard\. This puts both right\.\n/);
  assert.deepEqual(writes(fake), []);
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(linkOf("Shop/bot"), named("Shop bot").id);
  assert.equal(placeOf(), top);
  assert.ok([`PUT /api/projects/${id}/git/snapshot`, `PUT /api/projects/${id}/index`].every((w) => writes(fake).includes(w)), "the report is about the master folder again");
  fake.reset();
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything is linked already/);
  assert.deepEqual(writes(fake), []);

  // cut off before the master folder had its turn: the next run still gives it its place back
  const cut = await world();
  cut.fake.failNext = [{ match: /^POST \/api\/agent\/link$/, skip: 1, times: 1, status: 503, body: { error: "busy" } }];
  assert.equal((await cut.run(["--all", "--yes"], cut.top)).code, 1);
  assert.equal(cut.placeOf(), cut.bot);
  assert.equal((await cut.run(["--all", "--yes"], cut.top)).code, 0);
  assert.equal(cut.placeOf(), cut.top);

  const alone = await world();
  r = await alone.run(["--unlink"], alone.bot);
  assert.match(r.stdout, /What phd wrote into this folder is gone, and the folder around it has its place back\n +Now run phd link --all in .*Shop\. It sends the state of Git and the code index again/);
  assert.equal(alone.placeOf(), alone.top);
});

test("a service without a branch, as Git leaves a submodule after a clone, is linked too, and its pages wait for one", async () => {
  const pc = await computer(), { fake, run, at, env, service, named } = pc, library = service("library"), first = service("first");
  git(first, env, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "shared"); git(first, env, "commit", "-q", "-m", "shared");
  git(pc.box.root, env, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", first, at("Shop"));
  const waits = /\n  shared: no branch is checked out there, as Git leaves a submodule\. Its pages come when you check one out, such as git switch main, and run this command again\.\n/;
  let r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, waits);
  assert.match(r.stdout, /✓ shared +Shop shared #proj1 · new project · its pages wait for a branch\n/);
  assert.ok(existsSync(at("Shop/shared/.phd/SOP.md")), "the rules are there all the same");
  fake.reset();
  r = await run(["--all", "--yes"], at("Shop"));
  assert.match(r.stdout, waits);
  assert.match(r.stdout, /Everything is linked already\. Nothing was changed\./);
  assert.deepEqual([r.code, writes(fake)], [0, []]);
  git(at("Shop/shared"), env, "switch", "-q", "main");
  r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /no branch|wait/);

  // linked by hand on main, and the work goes on in another branch: the pages are main's, and that is no fault either
  const web = service("Shop/web");
  assert.equal((await run(["--create", "Web"], web)).code, 0);
  git(web, env, "switch", "-q", "--orphan", "new-design");
  r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ web +Web #proj\d · phd docs status in this folder says what to decide\n/);
  assert.ok(fake.calls(`/api/projects/${named("Shop shared").id}/docs/sync`, "GET").length > 0);
  fake.reset();
  assert.match((await run(["--all", "--yes"], at("Shop"))).stdout, /Everything is linked already/);
  assert.deepEqual(writes(fake), []);
});

test("a master folder that leaves its services out by hand gets them back into a search from it", async () => {
  // the steps of the user page before this command: the lines in .gitignore, and a link in each folder
  const pc = await computer(), { fake, run, at, service } = pc, top = service("Shop", { files: { ".gitignore": "/api/\nweb\n/old/\n/site copy/\n", ".ignore": "# mine\n/web/" } });
  for (const [rel, name] of [["Shop/api", "Api"], ["Shop/web", "Web"], ["Shop", "Shop"]]) assert.equal((await run(["--create", name], rel === "Shop" ? top : service(rel))).code, 0);
  cpSync(at("Shop/api"), at("Shop/site copy"), { recursive: true });
  writeTree(top, { "old/package.json": "{}" });
  let r = await run(["--all", "--check"], top);
  assert.match(r.stdout, /This folder +is linked to Shop #proj3\. Its \.ignore gets a line for api, so that a search from here finds it\n/);
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ This folder +Shop #proj3 · a search from here finds api\n/);
  const search = readFileSync(path.join(top, ".ignore"), "utf8");
  assert.match(search, /^# mine\n\/web\/\n\n# Added by phd link --all[^\n]*\n!\/api\/\n$/, "what a person wrote about web stays, and neither a copy nor a folder without a repository comes in");
  assert.equal(readFileSync(path.join(top, ".gitignore"), "utf8"), "/api/\nweb\n/old/\n/site copy/\n");
  fake.reset();
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything else is linked already/);
  assert.deepEqual(writes(fake), []);

  const own = await computer(), office = bench(own);
  writeFileSync(path.join(office, ".gitignore"), "/*\n!/.gitignore\n!/.phd.json\n");
  git(office, own.env, "init", "-q");
  r = await own.run(["--all", "--yes"], office);
  assert.match(r.stdout, /Its \.ignore gets a line for apps, so that a search from here finds them/);
  assert.match(readFileSync(path.join(office, ".ignore"), "utf8"), /\n!\/apps\/\n$/);
  assert.match((await own.run(["--all", "--yes"], office)).stdout, /Everything is linked already/);
});

test("a service in a folder called vendor or build is a service", async () => {
  const pc = await computer(), top = pc.at("Market");
  for (const rel of ["admin", "vendor", "apps/build"]) pc.service(`Market/${rel}`);
  writeTree(top, { "node_modules/x/package.json": "{}", "dist/package.json": "{}" });
  const r = await pc.run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Market holds 3 services/);
  assert.deepEqual(pc.fake.projects.map((p) => p.name).sort(), ["Market", "Market admin", "Market build", "Market vendor"]);
  assert.deepEqual(wouldAdd(top, pc.env).filter((f) => /vendor|build/.test(f)), [], "Git would take the repository in it as a part of the new one");
});

test("one repository for everything is one project", async () => {
  const pc = await computer(), top = pc.service("Shop", { files: { "backend/package.json": "{}", "website/package.json": "{}", "website/admin/package.json": "{}" } });
  const r = await pc.run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Shop is one Git repository for everything\n\n +backend +a part of this folder: it has no Git repository of its own\n +website +a part of this folder/);
  assert.match(r.stdout, /Next\n +The GitHub account of the project +choose it on its page, under Code, Git\n +Start Claude Code +in this folder\n +Commit +the new files here, such as \.phd\.json and CLAUDE\.md, for your other computers\n/);
  assert.deepEqual(pc.fake.projects.map((p) => p.name), ["Shop"]);
  assert.equal(pc.fake.groups.length, 0);
  assert.equal(existsSync(path.join(top, ".gitignore")), false);
});

test("another copy of a repository is left out: a worktree, a second clone, a copied folder", async () => {
  const pc = await computer(), { service, env, at, run, fake } = pc, address = "https://github.com/demo-work/api.git";
  const api = service("Shop/api", { address }), web = service("Shop/web");
  git(api, env, "worktree", "add", "-q", "-b", "feature", at("Shop/a feature"));       // its name comes before "api"
  service("Shop/api-old", { address: "git@github.com:Demo-Work/API" });
  assert.equal((await run(["--create", "Web"], web)).code, 0);
  cpSync(web, at("Shop/web copy"), { recursive: true });
  symlinkSync(service("elsewhere/bot"), at("Shop/bot"));      // the walk follows no link, and the plan says so
  const r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  for (const line of [/a feature +left out: another copy of api\n/, /api-old +left out: another copy of api /, /web copy +left out: another copy of web /]) assert.match(r.stdout, line);
  assert.deepEqual(fake.projects.map((p) => p.name), ["Web", "Shop api", "Shop"]);
  assert.deepEqual(wouldAdd(at("Shop"), env).filter((f) => /feature|old|copy/.test(f)), [], "none of them is a part of the new repository either");
  assert.match(r.stdout, /bot +left out: a link to a folder somewhere else\. Run phd link in that folder\n/);
  assert.equal(existsSync(at("elsewhere/bot/.phd.json")), false);
  assert.match((await run(["--all", "--yes"], at("Shop"))).stdout, /Everything (else )?is linked already/);
});

test("what the code index of a folder leaves out, or the list of the apps of a bench, is said below it in one line (#card1797)", async () => {
  const pc = await computer(), slip = { "package.json": "{}", ".phd-features.json": '[{ "name": "Orders", "dirs": ["src"] },]' };
  pc.service("Shop/api", { files: { ...slip, ...Object.fromEntries(Array.from({ length: 502 }, (_, i) => [`docs/p${i}.md`, "x"])) } });
  pc.service("Shop/app", { files: slip });
  pc.service("Shop/web");
  let r = await pc.run(["--all", "--yes"], pc.at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const below = (name) => { const lines = r.stdout.split("\n"), at = lines.findIndex((l) => l.startsWith(`  ✓ ${name} `)); return lines.slice(at + 1, at + 3).map((l) => /^ {4}\S/.test(l) && l.trim()); };
  const said = ".phd-features.json is not used: a comma too many in line 1. Until that is corrected, the features are guessed from the folders";
  assert.deepEqual(below("api"), [`${said} · 1 more: phd index in this folder names it`, false], r.stdout);
  assert.deepEqual([below("app"), below("web")[0]], [[said, false], false], r.stdout);
  assert.match((await runCli(["index"], { env: pc.env, cwd: pc.at("Shop/api") })).stdout, /\n {4}The index names 500 of 504 documents\n/, "and phd index names the rest");

  // both ways to link a bench hear of the apps that its list has no room for
  for (const [rel, args] of [["one-bench", ["--create", "One bench"]], ["all-bench", ["--all", "--yes"]]]) {
    const dir = bench(pc, ["sales_app"], rel);
    for (let i = 1; i <= 40; i++) writeTree(path.join(dir, "apps", `z${String(i).padStart(2, "0")}`), { ".git/HEAD": "" });
    if (rel === "one-bench") { git(dir, pc.env, "init", "-q"); git(dir, pc.env, "commit", "--allow-empty", "-q", "-m", "first"); git(dir, pc.env, "remote", "add", "origin", "https://github.com/demo-work/one-bench.git"); }
    r = await pc.run(args, dir);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /\n {4}40 of 43 apps were sent, the most that the dashboard takes of one bench\. Not sent: z38, z39 and z40\n/, r.stdout);
  }
});

test("names with spaces, quotes, Bengali letters, a leading dash and signs of .gitignore", async () => {
  const pc = await computer([{ id: "p_x", ref: "proj1", name: "Evil\u001b]0;owned\u0007 name", repoUrl: "https://github.com/demo-work/evil" }]), { service, at, run, env, fake } = pc;
  // the Finder of a Mac stores "ো" and "é" as two signs, and Git reads them as one
  const names = ["মোবাইল অ্যাপ", "-rf", "it's \"new\"", "a*b [1]", "#1 !", "back\\slash", "দোকান".normalize("NFD"), "Café".normalize("NFD"), " a space at both ends "], top = at("আমার পণ্য");
  for (const name of names) service(`আমার পণ্য/${name}`);
  service("আমার পণ্য/evil", { address: "https://github.com/demo-work/evil" });
  service("আমার পণ্য/one/api"); service("আমার পণ্য/two/api");
  mkdirSync(path.join(top, "aXb 1"));
  writeFileSync(path.join(top, "aXb 1", "kept.txt"), "x");
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /[\u0000-\u0009\u000b-\u001f]/, "nothing that a terminal would act on");
  assert.deepEqual(fake.projects.map((p) => p.name).slice(1).sort(), ["আমার পণ্য", ...names.map((n) => `আমার পণ্য ${n.normalize("NFC").trim()}`), "আমার পণ্য one api", "আমার পণ্য two api"].sort());
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md", "aXb 1/kept.txt"], "a sign in a name is a letter, not a pattern");
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything (else )?is linked already/);
});

test("a folder's name can be longer than a project's: the names that phd makes are cut between two letters, stay different, and the plan says so (#card1797)", async () => {
  const pc = await computer(), { service, at, run, env, fake } = pc, long = "b".repeat(220);
  const own = `${"Orders and deliveries ".repeat(9)}a\u{1F6D2} and the rest of a long name`, top = at(own);      // the 200th character is the first half of the emoji
  for (const rel of ["backend", `${long} one`, `${long} two`, `mobile/${"c".repeat(240)}`, `web/${"c".repeat(240)}`]) service(`${own}/${rel}`);
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const names = fake.projects.map((p) => p.name), roles = fake.projects.map((p) => p.groupRole);
  assert.equal(names.length, 6);
  for (const text of [...names, ...roles, fake.groups[0].name]) assert.ok(text.length <= 200 && !/\p{Cs}/u.test(text), text);
  assert.ok(names.includes(`${"Orders and deliveries ".repeat(9)}a`), "the emoji did not fit any more");
  assert.ok(names.some((name) => /^Orders and deliveries .* backend$/.test(name)), "the end tells two services apart, so the front gives way");
  assert.match(r.stdout, /\n  200 characters is the most for a name, so the new names in lines 0, 1, 2, 3, 4 and 5 are cut\. To give one of them another name, type its number in phd link --all\.\n/);
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything is linked already/);

  // What a person types is not cut: the dashboard says why it does not take it. The names that phd makes from it are.
  const typed = await computer(), folder = typed.at("Shop"), name = "Shop number ".repeat(18).trim();
  typed.service("Shop/api"); typed.service("Shop/web");
  const t = await talkToCli(["link", "--all"], { env: typed.env, cwd: folder, answers: ["0", name, "y"] });
  assert.equal(t.code, 1, t.stdout + t.stderr);
  assert.match(t.stdout, /\n  200 characters is the most for a name, so the new names in lines 1 and 2 are cut\. To give one of them another name, type its\s+number\.\n/);
  assert.match(t.stdout, /This folder: [^\n]*The name is too long: 215 characters, and 200 is the most\. Nothing was saved\./);
  assert.deepEqual(typed.fake.projects.map((p) => p.name.slice(-4)).sort(), [" api", " web"]);
  assert.equal(typed.fake.groups.length, 1);
});

test("what lies more than three folders below is named, and stays out of the new repository", async () => {
  const pc = await computer(), { service, at, run, env, fake } = pc, top = at("Shop"), backup = "sites/shop.test/private/backups/1-shop_test-database.sql.gz";
  service("Shop/web"); service("Shop/one/two/three/api");
  writeTree(bench(pc, ["sales_app"], "Shop/server/home/demo/bench"), { [backup]: "everything" });
  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Shop holds 1 service\n/);
  for (const [rel, line] of [["one/two/three/api", "phd link"], ["server/home/demo/bench", "phd link --all"]]) assert.ok(r.stdout.includes(`${rel}: more than three folders below this one. Run ${line} in that folder`), rel);
  assert.deepEqual(wouldAdd(top, env), [".gitignore", ".ignore", ".phd.json", ".phd/SOP.md", "CLAUDE.md"]);
  assert.deepEqual(fake.projects.map((p) => p.name), ["Shop web", "Shop"]);
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything else is linked already/);
  // a copy of a database stays out even where the bench was not seen
  writeTree(top, { [`old server/${backup}`]: "everything" });
  assert.deepEqual(wouldAdd(top, env).filter((f) => /old server/.test(f)), []);

  service("Clients/acme/2026/shop/api");
  r = await run(["--all"], at("Clients"));
  assert.match(r.stderr, /No service with a Git repository of its own is in this folder\n +fix: run phd link --all in the folder that holds all services of your product, such as acme\/2026\/shop\. For this folder alone: phd link/);
});

test("many folders with one reason are a few lines, and a library deep in the repository is none of them", async () => {
  const { at, run, service, env } = await computer(), top = service("Shop", { files: { "plan.md": "x" } }), lib = service("lib");
  service("Shop/web");
  git(top, env, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "third_party/c/libs/one");
  git(top, env, "commit", "-qm", "a library");
  for (let i = 0; i < 9; i++) makeRepo(at(`Shop/data/a/b/c${i}/d`), env, { a: "1" });
  for (let i = 0; i < 8; i++) writeTree(at(`Shop/tools/t${i}`), { "package.json": "{}" });
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Shop holds 9 services\n/);
  assert.doesNotMatch(r.stdout, /third_party/);
  assert.equal(r.stdout.match(/data\/a\/b\/c\d\/d +left out: more than three folders below/g).length, 5);
  assert.match(r.stdout, /\n {7}4 more folders +left out for the same reason\n/);
  assert.equal(r.stdout.match(/tools\/t\d +a part of this folder: it has no Git repository of its own/g).length, 5);
  assert.match(r.stdout, /\n {7}3 more folders +a part of this folder too\n/);
  assert.match(r.stdout, /Left out\n(?: {4}data\/a\/b\/c\d\/d: more than three .*\n){5} {4}4 more folders: for the same reason\n/);
  // each of them has its line all the same, and the library stays a part of the repository
  assert.deepEqual(wouldAdd(top, env).filter((f) => /^(data|web|third_party)/.test(f)), []);
  assert.doesNotMatch(readFileSync(path.join(top, ".gitignore"), "utf8"), /third_party/);
  assert.match((await run(["--all", "--yes"], top)).stdout, /Everything else is linked already/);
});

test("it refuses where no product can be, and asks the dashboard nothing", async () => {
  const pc = await computer(), { service, at, box, run, fake, env } = pc;
  const refused = async (cwd, message, fix) => { const r = await run(["--all", "--yes"], cwd); assert.equal(r.code, 1, r.stdout); assert.match(r.stderr, message); assert.match(r.stderr, fix); };
  service("home/project/api");
  await refused(box.home, /This is meant for the folder of one product, and this is your home folder/, /open the folder that holds the services/);
  await refused(path.dirname(box.home), /a folder around your home folder/, /phd link --all there/);
  await refused("/", /a folder around your home folder/, /phd link --all there/);
  for (let i = 0; i < 31; i++) mkdirSync(at("many", `r${i}`, ".git"), { recursive: true });
  await refused(at("many"), /More than 30 repositories are in this folder\. This is meant for the folder of one product/, /one product/);
  service("Shop/api", { files: { "src/a.js": "" } });
  await refused(at("Shop/api/src"), /This folder is a part of the repository .*Shop\/api/, /that folder, or in the one around it/);
  await refused(at("Shop/api"), /No service with a Git repository of its own is in this folder/, /the folder that holds all services[\s\S]*phd link/);
  writeTree(at("loose"), { "api/package.json": "{}", "web/package.json": "{}" });
  await refused(at("loose"), /No folder here has a Git repository of its own: api and web/, /git init[\s\S]*Several services in one folder/);
  assert.deepEqual(fake.requests, []);
  // a home folder that is a repository itself (its settings files) says nothing about the folders in it
  git(box.home, env, "init", "-q");
  assert.equal((await run(["--all", "--yes"], path.join(box.home, "project"))).code, 0);
  assert.ok(existsSync(path.join(box.home, "project", ".git")));
});

test("a number changes one folder: another name, a project that exists, or left out", async () => {
  const { fake, top, env, named, linkOf } = await product();
  const answers = ["0", "Acme shop", "1", "#proj7", "1", "#proj99", "1", "7", "3", "-", "1", "shop WEBSITE", "2", "Acme shop", "2", "Phones", "y"];
  const r = await talkToCli(["link", "--all"], { env, cwd: top, answers });
  assert.deepEqual([r.code, r.unasked], [0, 0], r.stdout + r.stderr);
  assert.match(r.stdout, /1  backend +a new project "Acme shop backend"/, "a new name for the folder is the first word of the others");
  assert.match(r.stdout, /Shop website #proj7 is planned for website already\. Change that one first\./);
  assert.match(r.stdout, /No project has the short name #proj99\./);
  assert.match(r.stdout, /3  website +left out: as you chose/);
  assert.match(r.stdout, /1  backend +goes to Shop website #proj7, as you chose/);
  assert.match(r.stdout, /Acme shop is planned for This folder already/);
  assert.deepEqual(fake.projects.map((p) => p.name), ["Shop website", "Phones", "Acme shop"]);
  assert.deepEqual([linkOf("My product/backend"), linkOf("My product/mobile app"), linkOf("My product")], ["p_shop", named("Phones").id, named("Acme shop").id]);
  assert.equal(existsSync(path.join(top, "website", ".phd.json")), false);
  assert.equal(fake.groups[0].name, "Acme shop");
  assert.equal(named("Shop website").repoUrl, "https://github.com/demo-shop/website", "the address of the project stays");
});

test("what a person may type by mistake makes no project, and links no folder", async () => {
  const { fake, top, env, at, run, box } = await product(), before = photo(box.root);
  // y belongs to the question before, and is no name for a project
  const r = await talkToCli(["link", "--all"], { env, cwd: top, answers: ["1", "y", "1", "No", "1", "", "n"] });
  assert.deepEqual([r.code, r.unasked], [0, 0], r.stdout + r.stderr);
  assert.match(r.stdout, /backend: a new name, the short name of a project such as #proj7, or - to\s+leave this folder out\. Return goes back\./);
  assert.equal(r.stdout.match(/Nothing was changed for backend\./g).length, 3);
  assert.doesNotMatch(r.stdout, /a new project "(y|No)"/);

  // phd link looks at the folder it runs in: a word behind it was not heard, and that folder was linked
  for (const [args, words] of [[["all"], /phd link does not know "all"\n +fix: phd link --all +a folder with several services, or a bench/], [["-all"], /does not know "-all"\n +fix: phd link --all /],
    [["--all", "--yes", "mobile app"], /phd link does not know "mobile app"\n +fix: open that folder in the terminal \(cd "mobile app"\), then run phd link there/], [[at("My product", "backend")], /fix: open that folder in the terminal/],
    [["#proj7"], /phd link does not know "#proj7"\n +fix: phd link --project "#proj7" +a project that exists/], [["package.json"], /fix: phd link --project /], [["-x"], /fix: phd link --help/]]) {
    const no = await run(args, args[0] === "--all" ? top : at("My product/website"));
    assert.equal(no.code, 1, no.stdout);
    assert.match(no.stderr, words);
  }
  assert.deepEqual(writes(fake), []);
  assert.deepEqual(photo(box.root), before);
  const here = await run(["."], at("My product/website"));      // "this folder", as in git add .
  assert.equal(here.code, 0, here.stderr);
  assert.match(here.stdout, /→ Shop website #proj7/);
});

test("the plan says who joins the group, that a choice counts for this time, and that a project keeps its address", async () => {
  const pc = await computer([{ id: "p_old", ref: "proj1", name: "Old shop", repoUrl: "https://github.com/demo-shop/old" }]), { run, service, at, env, named } = pc, top = at("Shop");
  service("Shop/api", { address: "https://github.com/demo-work/api" }); service("Shop/web");
  let r = await talkToCli(["link", "--all"], { env, cwd: top, answers: ["1", "#proj1", "y"] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\n  api: the dashboard has another repository for Old shop, github\.com\/demo-shop\/old, and keeps it\. To change it, open that project and press Edit\.\n/);
  // Disconnected in the dashboard, it stays so. Its number alone connects it again, and only then it asks what else it can be (#card1716).
  Object.assign(named("Shop web"), { groupId: null, groupRole: null });
  r = await talkToCli(["link", "--all"], { env, cwd: top, answers: ["2", "2", "-", "n"] });
  assert.match(r.stdout, /\n  web joins the group Shop, so Claude knows that they belong together\.\n/);
  assert.match(r.stdout, /web +left out: as you chose, for this time\n/);

  // a bench with a repository on GitHub: its project has the address of the app, whose pull requests it shows
  const own = await computer(), office = bench(own);
  git(office, own.env, "init", "-q"); git(office, own.env, "remote", "add", "origin", "https://github.com/demo-work/my-bench.git");
  assert.equal((await own.run(["--all", "--yes"], office)).code, 0);
  own.fake.projects[0].repoUrl = "https://github.com/demo-work/sales_app";
  assert.doesNotMatch((await own.run(["--all", "--check"], office)).stdout, /another repository/);
});

test("one folder that is refused does not stop the others, and the next run does it", async () => {
  const { fake, run, top } = await product();
  fake.failNext = [{ match: /^POST \/api\/projects$/, skip: 1, times: 1, status: 500, body: { error: "made-up trouble" } }, { match: /^PUT .*\/index$/, times: 1, status: 503, body: { error: "busy" } }];
  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /○ backend +My product backend #proj2[\s\S]*✗ mobile app +[^\n]*made-up trouble[\s\S]*✓ website[\s\S]*✓ This folder/);
  assert.match(r.stdout, /Not done \(2\)\n +backend: the code index was not sent: [^\n]*busy\n +mobile app: /);
  assert.match(r.stderr, /2 of 4 folders are done\n +fix: run phd link --all again/);
  fake.reset();
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(fake.projects.map((p) => p.name).sort(), ["My product", "My product backend", "My product mobile app", "Shop website"]);
  assert.equal(writes(fake).filter((w) => w === "POST /api/projects").length, 1);
  assert.equal(writes(fake).filter((w) => /\/index$/.test(w)).length, 3, "the one that is new, the one that was not sent, and the folder around them, which held the code of the new one");
  assert.equal(fake.groups.length, 1);
});

test("a name that is taken is said in words that help", async () => {
  const { fake, run, top } = await product();
  fake.failNext = [{ match: /^POST \/api\/projects$/, times: 1, status: 409, body: { error: "a project named x already exists" } }];
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /the dashboard does not take the name "My product backend"\. Run phd link --all again, type the number of this folder and give it another name/);
});

test("signed out, or marked offline, in the middle: it stops there and says what to do", async () => {
  for (const [status, body, words] of [[401, { error: "unauthorized" }, /phd login/], [403, { error: "device is offline. Resume it in Devices.", code: "device_paused" }, /device is offline/]]) {
    const { fake, run, top } = await product();
    fake.failNext = [{ match: /^POST \/api\/agent\/link$/, skip: 1, times: 9, status, body }];
    const r = await run(["--all", "--yes"], top);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /✓ backend[\s\S]*✗ mobile app[\s\S]*Not done \(3\)[\s\S]*website and This folder: not begun/);
    assert.match(r.stdout + r.stderr, words);
    assert.equal(fake.calls("/api/agent/link", "POST").length, 2, "the next folder would hear the same");
  }
});

test("what a person has set stays: a link, a role, a group", async () => {
  const pc = await computer([
    { id: "p_api", ref: "proj1", name: "Orders", groupId: "g_shop", groupRole: "the heart of it" },
    { id: "p_web", ref: "proj2", name: "Old web", groupId: "g_old", groupRole: "website" },
    { id: "p_pay", ref: "proj3", name: "Payments", repoUrl: "https://github.com/demo-work/pay" },
  ]), { fake, service, run, at, named } = pc;
  fake.groups.push({ id: "g_shop", ref: "grp1", name: "Shop", description: "What I wrote" }, { id: "g_old", ref: "grp2", name: "Old", description: null });
  for (const [rel, id] of [["api", "p_api"], ["web", "p_web"], ["pay", null]]) {
    const dir = service(`Shop/${rel}`, { address: `https://github.com/demo-work/${rel}` });
    if (id) writeFileSync(path.join(dir, ".phd.json"), JSON.stringify({ project: id, url: fake.url, note: "mine" }));
  }
  const r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /web +is linked to Old web #proj2\. It stays in the group Old/);
  assert.match(r.stdout, /connected in the group Shop/);
  assert.deepEqual(fake.projects.map((p) => [p.name, p.groupId, p.groupRole]), [["Orders", "g_shop", "the heart of it"], ["Old web", "g_old", "website"], ["Payments", "g_shop", "pay"], ["Shop", "g_shop", "master folder"]]);
  assert.equal(fake.groups.length, 2);
  assert.equal(JSON.parse(readFileSync(at("Shop/api/.phd.json"), "utf8")).note, "mine");
  assert.equal(named("Payments").repoUrl, "https://github.com/demo-work/pay");
});

test("the project of a service is in the Bin: it is left out, with what to do, and a new one is connected by the same command", async () => {
  const pc = await computer(), { fake, service, run, at, named, linkOf } = pc;
  const web = service("Shop/web"); service("Shop/api");
  assert.equal((await run(["--all", "--yes"], at("Shop"))).code, 0);
  fake.projects = fake.projects.filter((p) => p.name !== "Shop web"); fake.reset();
  let r = await run(["--all", "--yes"], at("Shop"));
  assert.match(r.stdout, /web +left out: its \.phd\.json names a project that is not in this dashboard/);
  assert.match(r.stdout, /  web: take its project back from the Bin in the dashboard\. For a new one, run phd link --create "<name>" in that folder\. If the link was a mistake, run phd unlink "web" here\.\n/);
  assert.match(r.stdout, /Everything else is linked already\. Nothing was changed\./);
  assert.deepEqual([r.code, writes(fake)], [0, []]);
  // in the folder itself each command says the same, and none of them calls the link a good one (#card1665)
  fake.accounts = {};      // status and doctor ask for the few words of the accounts, not for the project with its file tree
  const phd = (...args) => runCli(args, { env: pc.env, cwd: web }), way = /[Tt]ake it back from the Bin there\. For another one: phd link --project <ref>, or phd link --create "<name>"/;
  await runWorker({ ...pc.env, PHD_HOOK_PAYLOAD: JSON.stringify({ kind: "stop", root: web, projectId: linkOf("Shop/web"), cwd: web }) });      // Claude worked there: phd status ends with what its hook met
  for (const args of [["git"], ["index"], ["docs", "sync"], ["link"], ["status"], ["doctor"]]) {
    r = await phd(...args);
    assert.match(r.stdout + r.stderr, way, args.join(" "));
    assert.doesNotMatch(r.stdout + r.stderr, /404|✓ this folder is linked/, args.join(" "));
  }
  assert.equal((await run(["--create", "New web"], web)).code, 0);
  r = await run(["--all", "--yes"], at("Shop"));
  assert.match(r.stdout, /web +is linked to New web #/);
  assert.deepEqual([named("New web").groupId, named("New web").groupRole, fake.groups.length], [fake.groups[0].id, "web", 1]);
});

test("a folder that cannot be linked is named with the next step, and nothing is called linked that is not", async () => {
  // every folder came with the link of another dashboard
  let pc = await computer(), top = pc.at("Shop");
  for (const rel of ["Shop/api", "Shop/web"]) writeFileSync(path.join(pc.service(rel), ".phd.json"), JSON.stringify({ project: "p_other", url: "https://other.example.com" }));
  writeFileSync(path.join(pc.service("Shop"), ".phd.json"), JSON.stringify({ project: "p_top", url: "https://other.example.com" }));
  writeFileSync(path.join(top, ".gitignore"), "/api/\n/web/\n");
  let r = await pc.run(["--all", "--yes"], top);
  assert.match(r.stdout, /This folder, api and web: to link them to this dashboard instead, run phd link in each of them\.\n/);
  assert.match(r.stdout, /None of these folders is linked to this dashboard\. Nothing was changed\.\n/);
  assert.doesNotMatch(r.stdout, /linked already/);
  assert.deepEqual([r.code, writes(pc.fake)], [0, []]);
  assert.equal((await pc.run(["--create", "Api"], pc.at("Shop/api"))).code, 0);
  assert.match((await pc.run(["--all", "--check"], top)).stdout, /api +is linked to Api #proj1/);

  // the project has another folder on this computer: phd link moves it here
  pc = await computer(); top = pc.at("Shop");
  const address = "https://github.com/demo-work/api.git", old = pc.service("old/api", { address });
  assert.equal((await pc.run(["--create", "Orders"], old)).code, 0);
  pc.service("Shop/api", { address }); pc.service("Shop/web");
  r = await pc.run(["--all", "--check"], top);
  assert.match(r.stdout, /api +left out: Orders #proj1 is linked to .*old\/api on this computer/);
  assert.match(r.stdout, /\n  api: to use this folder instead of the other one, run phd link in it\.\n/);
  assert.equal((await pc.run([], pc.at("Shop/api"))).code, 0);
  assert.match((await pc.run(["--all", "--check"], top)).stdout, /api +is linked to Orders #proj1/);

  // Git opens none of the repositories: they belong to another user of the computer, as after sudo git clone
  pc = await computer(); top = pc.at("Shop");
  pc.service("Shop/api"); pc.service("Shop/web");
  const env = { ...pc.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" };
  r = await runCli(["link", "--all", "--yes"], { env, cwd: top });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Git does not open the repositories in this folder: api and web\n +fix: run git status in one of them\. It says why/);
  pc.service("Shop");
  r = await runCli(["link", "--all", "--yes"], { env, cwd: top });
  assert.match(r.stderr, /Git does not open the repository of this folder\n +fix: run git status here\. It says why/);
  assert.deepEqual(writes(pc.fake), []);
  assert.equal(existsSync(path.join(top, ".ignore")), false);

  // the project of one app of a bench is in the Bin
  pc = await computer(); top = bench(pc);
  assert.equal((await pc.run(["--create", "Sales"], path.join(top, "apps/sales_app"))).code, 0);
  pc.fake.projects = [];
  assert.match((await pc.run(["--all", "--check"], top)).stdout, /sales_app +its \.phd\.json names a project that is not in this dashboard/);
});

test("a repository that is cloned with a second name for SSH, as for a second account, finds its project", async () => {
  const { at, run, service, fake, linkOf } = await computer([{ id: "p_shop", ref: "proj7", name: "Old website", repoUrl: "https://github.com/demo-shop/website" }]);
  service("Shop/website", { address: "git@github.com-work:demo-shop/website.git" });
  const r = await run(["--all", "--yes"], at("Shop"));
  assert.match(r.stdout, /1  website +goes to Old website #proj7, by its Git address +github\.com\/demo-shop\/website\n/);
  assert.equal(linkOf("Shop/website"), "p_shop");
  assert.deepEqual(fake.projects.map((p) => p.name), ["Old website", "Shop"]);
});

test("a service that gets its address on GitHub later is news for the dashboard, and only once", async () => {
  const { at, run, service, fake, named, env } = await computer(), api = service("Shop/api"), web = service("Shop/web", { address: "https://github.com/demo-work/web.git" });
  assert.equal((await run(["--all", "--yes"], at("Shop"))).code, 0);
  const told = (name) => fake.git.get(named(name).id).at(-1).repos[0].remoteUrl, sent = (name) => `PUT /api/projects/${named(name).id}/git/snapshot`;
  const again = async (names, how = ", with the address") => {
    fake.reset();
    const r = await run(["--all", "--yes"], at("Shop"));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(writes(fake).filter((w) => w !== "POST /api/devices"), names.map((n) => sent(`Shop ${n}`)));
    if (names.length) assert.ok(r.stdout.includes(`The state of Git of ${names.join(" and ")} is sent to the dashboard${how}.`), r.stdout);
    else assert.match(r.stdout, /Everything is linked already\. Nothing was changed\./);
    assert.doesNotMatch(r.stdout, /of each folder/);
  };
  await again([]);
  git(api, env, "remote", "add", "origin", "https://demo-work@github.com/demo-work/api.git");
  git(web, env, "remote", "set-url", "origin", "https://github.com/demo-shop/web.git");
  fake.failNext = [{ match: /git\/snapshot$/, times: 1, status: 400, body: { error: "made-up trouble" } }];
  assert.match((await run(["--all", "--yes"], at("Shop"))).stdout, /Not done \(1\)\n +api: the state of Git was not sent: .*made-up trouble/);
  await again(["api"]);      // the one that was refused
  assert.deepEqual([told("Shop api"), told("Shop web")], ["https://github.com/demo-work/api.git", "https://github.com/demo-shop/web.git"]);
  await again([]);
  git(web, env, "remote", "remove", "origin");
  await again(["web"], "");
  assert.equal(told("Shop web"), null);
  await again([]);
});

test("the code index of the master folder holds no code of a folder with a project of its own, also when it did before", async () => {
  const pc = await product(), { fake, run, top, env } = pc;
  const phd = (args, cwd) => runCli(args, { env, cwd });
  makeRepo(top, env, { ".gitignore": "/backend/\n/website/\n/mobile app/\n/desktop app/\n/client/\n" });
  assert.equal((await run(["--create", "My product"], top)).code, 0);
  assert.equal((await phd(["index"], top)).code, 0);
  const index = () => fake.index.get(pc.named("My product").id).index, held = () => JSON.stringify([index().dirTree, index().features, index().docs]);
  assert.match(held(), /backend/, "one project so far, so all of it is there");
  // a service of a client, who has a dashboard of their own
  pc.service("My product/client", { files: { "prices of the client.js": "1", ".phd.json": JSON.stringify({ project: "p_client", url: "https://other.example.com" }) } });

  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /client +left out: its \.phd\.json names another dashboard/);
  assert.doesNotMatch(held(), /backend|website|mobile|client/);
  assert.match(held(), /desktop app/, "what has no project of its own stays in this one");

  // a service that is linked alone leaves the index with the next run, and then there is nothing left to do
  const late = pc.service("My product/late service", { files: { "late.js": "1" } });
  assert.equal((await phd(["index"], top)).code, 0);
  assert.match(held(), /late service/);
  assert.equal((await run(["--create", "Late service"], late)).code, 0);
  r = await run(["--all", "--yes"], top);
  assert.doesNotMatch(held(), /late service/);
  fake.reset();
  assert.match((await run(["--all"], top)).stdout, /Everything else is linked already\. Nothing was changed\./);
  assert.deepEqual(writes(fake), []);
});

test("phd status and phd doctor name the command for all apps in a bench that is not linked, and the short one in every other folder", async () => {
  const pc = await computer(), dir = bench(pc, ["mill_app"], "mill-bench"), other = pc.service("website"), phd = (args, cwd) => runCli(args, { env: pc.env, cwd });
  for (const cwd of [dir, path.join(dir, "sites"), path.join(dir, "apps", "mill_app")]) {
    assert.match((await phd(["status"], cwd)).stdout, /this folder not linked {2}→ phd link --all\n/, cwd);
    assert.match((await phd(["doctor"], cwd)).stdout, /this folder is not linked to a project[^\n]*To link it: phd link --all\n/, cwd);
  }
  assert.match((await phd(["status"], other)).stdout, /this folder not linked {2}→ phd link\n/);
  assert.match((await phd(["doctor"], other)).stdout, /this folder is not linked to a project[^\n]*To link it: phd link\n/);
});

test("the code index of the master folder is not sent again for a folder that the walk through the code knows already", async () => {
  const pc = await computer(), { run, fake, env, at } = pc, top = pc.service("Shop"), rest = async () => {
    fake.reset();
    const r = await run(["--all"], top);
    assert.match(r.stdout, /Everything (else )?is linked already\. Nothing was changed\./);
    assert.deepEqual(writes(fake), []);
  };
  pc.service("Shop/web");
  // a repository that was divided: its own .git is gone, its link is still there, and the services are in it
  writeTree(at("Shop/platform"), { ".phd.json": JSON.stringify({ project: "p_before", url: fake.url }) });
  pc.service("Shop/platform/api"); pc.service("Shop/platform/worker");
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  await rest();
  // a second clone of the master folder in it: its link names the same project, so its files are a part of this index
  git(top, env, "add", ".phd.json"); git(top, env, "commit", "-qm", "link");
  git(top, env, "clone", "-q", top, at("Shop/copy")); git(top, env, "remote", "add", "origin", "https://github.com/demo-work/shop.git");
  git(at("Shop/copy"), env, "remote", "set-url", "origin", "https://github.com/demo-work/shop.git");
  const r = await run(["--all", "--yes"], top);
  assert.match(r.stdout, /copy +left out: another copy of this folder/);
  await rest();
});

test("an app of a bench that came later is sent to the folder around the bench, which takes it along and connects it", async () => {
  const pc = await computer(), mill = pc.at("Mill"), phd = (args, cwd) => runCli(args, { env: pc.env, cwd });
  pc.service("Mill/website");
  assert.equal((await pc.run(["--all", "--yes"], mill)).code, 0);
  const dir = bench(pc, ["mill_app"], "Mill/mill-bench"), app = makeRepo(path.join(dir, "apps", "new_app"), pc.env, { "new_app/hooks.py": "" }), deep = path.join(bench(pc, ["far_app"], "Mill/a/b/c/far-bench"), "apps", "far_app");
  pc.fake.accounts = Object.fromEntries(pc.fake.projects.map((p) => [p.id, {}]));      // a dashboard that knows the question about accounts
  let r = await phd(["link"], app);
  assert.ok(r.stderr.includes(`phd link --all in ${mill}     this folder is an app of the bench mill-bench. It makes one project for the bench with all its apps`), r.stderr);
  assert.doesNotMatch(r.stderr, /every new folder/);
  r = await phd(["git", "account", "demo-work"], app);
  assert.match(r.stdout, /Afterwards run phd link --all in the folder Mill\. It makes one project for the bench with all its apps\./);
  // the folder of the bench itself, where somebody made a repository, is no app
  git(dir, pc.env, "init", "-q");
  r = await phd(["link"], dir);
  assert.ok(r.stderr.includes(`phd link --all in ${mill}     this folder is a Frappe bench. It makes one project for it with all its apps`), r.stderr);
  r = await talkToCli(["link"], { env: pc.env, cwd: dir, answers: [null] });
  assert.match(r.stdout, /\n +It is a Frappe bench\. To make one project for it with all its apps, press Ctrl\+C and run phd link --all in \S*Mill\n/);
  // too deep for the folder around it: there the bench has its own run
  r = await phd(["link"], deep);
  assert.ok(r.stderr.includes(`phd link --all in ${path.dirname(path.dirname(deep))} `), r.stderr);
  assert.equal((await pc.run(["--all", "--yes"], mill)).code, 0);
  assert.equal(pc.named("mill-bench").groupId, pc.named("Mill").groupId);
  assert.match((await phd(["link"], app)).stdout, /This app belongs to the bench mill-bench #proj3, which is linked\. There is nothing to do here\./);
});

test("phd link in a folder with a bench never says git init: that would take in the passwords of its databases", async () => {
  const pc = await computer();
  bench(pc, ["sales_app"], "Work/sales-bench");
  for (const more of [{}, { "mobile/pubspec.yaml": "name: shop\n" }]) {
    writeTree(pc.at("Work"), more);
    const r = await runCli(["link"], { env: pc.env, cwd: pc.at("Work") });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /phd link --all/);
    assert.doesNotMatch(r.stderr, /git init/);
  }
});

test("a bench in a master folder with an address of its own is news once, too", async () => {
  const pc = await computer(), top = pc.at("Mill"), dir = bench(pc, ["mill_app"], "Mill/mill-bench");
  pc.service("Mill/website");
  assert.equal((await pc.run(["--all", "--yes"], dir)).code, 0);
  assert.equal((await pc.run(["--all", "--yes"], top)).code, 0);
  git(dir, pc.env, "remote", "add", "origin", "https://github.com/demo-work/mill-bench.git");
  assert.equal((await pc.run(["--all", "--yes"], top)).code, 0);
  assert.match((await pc.run(["--all"], top)).stdout, /Everything is linked already\. Nothing was changed\./);
});

test("a folder that belongs to somebody else is named in words, and the next run does it", { skip: process.getuid?.() === 0 && "root may write everywhere" }, async () => {
  const { at, run, service, fake } = await computer(), api = service("Shop/api");
  service("Shop/web");
  const says = /api\/\.phd\.json\. The folder belongs to another user of this computer, or it is locked/;
  chmodSync(api, 0o555);
  let r = await run(["--all", "--yes"], at("Shop"));
  assert.equal(r.code, 1);
  assert.match(r.stdout, says);
  assert.doesNotMatch(r.stdout + r.stderr, /EACCES|node:fs/);
  r = await run(["--create", "Another"], api);
  assert.equal(r.code, 1);
  assert.match(r.stderr, says);
  assert.doesNotMatch(r.stderr, /EACCES|node:fs|link\.mjs/);
  chmodSync(api, 0o755);
  assert.equal((await run(["--all", "--yes"], at("Shop"))).code, 0);
  assert.equal(fake.groups.length, 1);

  // one that phd may not look into is named, and gets no line in .gitignore: nobody knows what it is
  chmodSync(api, 0o311);
  r = await run(["--all", "--yes"], at("Shop"));
  chmodSync(api, 0o755);
  assert.match(r.stdout, /Shop holds 1 service\n[\s\S]*\n {7}api +left out: phd may not look into it\. It belongs to another user of this computer, or it is locked\n[\s\S]*Everything else is linked already/);

  for (const dir of [api, at("Shop/web")]) chmodSync(dir, 0o311);
  r = await run(["--all"], at("Shop"));
  for (const dir of [api, at("Shop/web")]) chmodSync(dir, 0o755);
  assert.match(r.stderr, /No service with a Git repository of its own is in this folder, as far as phd can see\. It may not look into api and web\n/);

  // the folder itself cannot be looked into: "no service is in this folder" would be false
  chmodSync(at("Shop"), 0o311);
  r = await run(["--all"], at("Shop"));
  chmodSync(at("Shop"), 0o755);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /phd cannot use \S+\/Shop\. The folder belongs to another user/);
});

test("what the disk answers is put into words, and nothing else is taken for the disk", () => {
  const e = (code, syscall, more) => Object.assign(new Error(`${code}: made-up, ${syscall}`), { code, syscall, ...more });
  assert.equal(explain(e("EACCES", "open", { path: "/x/.phd.json" })), "phd cannot use /x/.phd.json. The folder belongs to another user of this computer, or it is locked");
  assert.match(explain(e("EPERM", "scandir", { path: "/x/Desktop/Shop" })), process.platform === "darwin" ? /or your terminal may not open it\. To allow that, open System Settings, Privacy & Security, Files & Folders$/ : /or it is locked$/);
  assert.equal(explain(e("ENOSPC", "write")), "phd cannot use a file. The disk of this computer is full");
  for (const other of [e("EACCES", "spawn git", { path: "git" }), e("EACCES", "connect", { address: "127.0.0.1" }), new Error("made-up"), e("ENOENT", "open", { path: "/x" })]) assert.equal(explain(other), other.message);
});

test("somebody connects a project while the run is under way: their group stays", async () => {
  const { fake, run, top, named } = await product();
  fake.onWrite = (entry, when) => { if (entry.path === "/api/groups" && when === "after") Object.assign(named("Shop website"), { groupId: "g_theirs", groupRole: "theirs" }); };
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual([named("Shop website").groupId, named("Shop website").groupRole], ["g_theirs", "theirs"]);
  assert.equal(named("My product backend").groupId, fake.groups[0].id);
});

test("two windows at the same time, or a plan that has grown old, make no second group", async () => {
  const { fake, run, top, env, named, box } = await product(), before = photo(top);
  const first = tryLock(path.join(lockDir(env), "link-all.lock"));      // the other window is at work
  assert.equal((await run(["--all", "--check"], top)).code, 0);
  let r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /phd link --all or phd unlink is at work in another window already\. Nothing was changed here\n +fix: wait until it is done, then run phd link --all again\. It does what is left/);
  assert.deepEqual(writes(fake), []);
  assert.deepEqual(photo(top), before);
  first.release();

  // the other one was done while the plan stood here: its group is found, although the plan says that there is none
  fake.onWrite = (entry, when) => {
    if (when !== "after" || !/\/index$/.test(entry.path) || fake.groups.length) return;
    fake.groups.push({ id: "g_first", ref: "grp1", name: "My product", description: null });
    Object.assign(named("Shop website"), { groupId: "g_first", groupRole: "website" });
  };
  r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(fake.groups.length, 1);
  assert.deepEqual(fake.projects.map((p) => p.groupId), Array(4).fill("g_first"));
  assert.equal(existsSync(path.join(lockDir(env), "link-all.lock")), false, box.root);
});

test("a .gitignore that is a link is not written through, and no repository is made without it", async () => {
  const { box, fake, run, top, linkOf } = await product();
  writeFileSync(path.join(box.root, "elsewhere"), "x");
  symlinkSync(path.join(box.root, "elsewhere"), path.join(top, ".gitignore"));
  const r = await run(["--all", "--yes"], top);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /✗ This folder +\.gitignore is a symbolic link to a file outside the project, so phd does not write to it/);
  assert.equal(readFileSync(path.join(box.root, "elsewhere"), "utf8"), "x");
  assert.equal(existsSync(path.join(top, ".git")), false);
  assert.equal(existsSync(path.join(top, ".ignore")), false);
  assert.ok(linkOf("My product/backend"), "the services are done");
  assert.equal(fake.groups.length, 1);
});

test("a run inside a Git hook makes the repository here, and with the person's own first branch", async () => {
  const { box, env, top } = await product(), other = makeRepo(path.join(box.root, "other"), env);
  const head = readFileSync(path.join(other, ".git", "HEAD"), "utf8");
  git(box.root, env, "config", "--global", "init.defaultBranch", "trunk");
  const { makeRepository } = await import("../lib/masterRepo.mjs"), kept = { ...process.env };
  try {
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1", GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other });
    await makeRepository(top).catch(() => {});      // reading it back needs lib/git.mjs, which follows GIT_DIR as every command does
  } finally { for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_DIR", "GIT_WORK_TREE"]) if (kept[k] === undefined) delete process.env[k]; else process.env[k] = kept[k]; }
  assert.equal(readFileSync(path.join(top, ".git", "HEAD"), "utf8"), "ref: refs/heads/trunk\n");
  assert.equal(readFileSync(path.join(other, ".git", "HEAD"), "utf8"), head);
});

test("the keys that the code map never reads are left out of a new repository too", async () => {
  const { run, top, env } = await product();
  const keys = [".env", ".env.local", "server.pem", "tls.key", "a.p12", "a.pfx", "a.keystore", "a.jks", "id_rsa", "id_ed25519.old", "credentials-prod.json", "x.secret", "secrets.json", "secrets.yaml", "secrets.yml", "secrets.toml", "secrets.env", "secrets.ini", "secrets.cfg", "secrets.conf", "secrets.properties", "secrets.plist", "secrets.xml", "secrets.txt",
    "service-account-1.json", "google-services.json", "GoogleService-Info.plist", ".npmrc", ".pypirc", ".netrc", ".git-credentials", ".pgpass", ".htpasswd", "x.tfstate", "x.tfvars", "site_config.json", "common_site_config.json", "id_dsa", "id_ecdsa"];
  for (const k of keys) assert.ok(isNeverRead(k), k);
  writeTree(top, Object.fromEntries([...keys, ".env.example"].map((k) => [`ops/${k}`, "x"])));
  assert.equal((await run(["--all", "--yes"], top)).code, 0);
  assert.deepEqual(wouldAdd(top, env).filter((f) => f.startsWith("ops/")), ["ops/.env.example"]);
});

test("phd link names phd link --all where it is the way on, and the flags explain themselves", async () => {
  const pc = await computer(), { run, service, at, fake } = pc, top = bench(pc);
  service("Shop/api");
  for (const cwd of [top, at("Shop")]) { const r = await run([], cwd); assert.equal(r.code, 1); assert.match(r.stderr, /fix: phd link --all /, cwd); }
  mkdirSync(at("empty"));
  assert.match((await run([], at("empty"))).stderr, /git init, then run phd link/);
  for (const [args, words] of [[["--all", "--create", "X"], /--create is for one folder, and --all is for all/], [["--all", "--unlink"], /--unlink is for one folder/], [["--check"], /--check goes with --all/], [["--yes"], /--yes goes with --all/], [["--all", "--check", "--yes"], /Use one of them/]]) {
    const r = await run(args, at("Shop"));
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, words);
  }
  const help = await runCli(["link", "--help"], { env: { ...pc.env, PHD_TOKEN: "", PHD_URL: "" }, cwd: at("empty") });
  assert.equal(help.code, 0, "without a sign-in too");
  for (const flag of ["--all", "--check", "--yes", "--create", "--project", "--framework", "--unlink"]) assert.ok(help.stdout.includes(flag), flag);
  assert.deepEqual(writes(fake), []);
});

test("the plan, without a disk: one project for one folder, and what is sure comes first", () => {
  const folder = (rel, more = {}) => ({ rel, dir: `/x/Shop${rel && `/${rel}`}`, address: null, own: null, ...more });
  const does = (folders, projects, o) => planFolders({ folders, projects, ...o }).folders.map((f) => [f.rel, f.does, f.project?.id ?? f.name ?? f.why, f.by].filter((x) => x !== undefined));
  const P = (id, name, more = {}) => ({ id, ref: id, name, ...more });
  // the project of the backend has the name of the product: it stays the backend's
  assert.deepEqual(does([folder(""), folder("backend", { address: "https://github.com/d/shop" })], [P("p1", "Shop", { repoUrl: "git@github.com:d/shop.git" })]),
    [["", "new", "Shop master folder"], ["backend", "join", "p1", "address"]]);
  // made by a run that was cut off before it wrote .phd.json: known by its path, although somebody renamed it
  assert.deepEqual(does([folder(""), folder("api")], [P("p1", "Renamed", { rootPath: "/x/Shop/api/" })]), [["", "new", "Shop"], ["api", "join", "p1", "path"]]);
  // a name that belongs to another repository, or to another folder on this computer, is not taken over
  assert.deepEqual(does([folder(""), folder("api", { address: "https://github.com/d/api" })], [P("p1", "shop API", { repoUrl: "https://github.com/other/api" })]), [["", "new", "Shop"], ["api", "new", "Shop api 2"]]);
  assert.deepEqual(does([folder(""), folder("api")], [P("p1", "Shop api")], { elsewhere: () => "/y/api" }), [["", "new", "Shop"], ["api", "new", "Shop api 2"]]);
  assert.deepEqual(does([folder(""), folder("api")], [P("p1", "Shop-API")]), [["", "new", "Shop"], ["api", "join", "p1", "name"]]);
  // .phd.json wins over everything, and one that leads nowhere is left alone
  assert.deepEqual(does([folder(""), folder("api", { own: { project: "p2" }, address: "https://github.com/d/api" })], [P("p1", "Shop api", { repoUrl: "https://github.com/d/api" }), P("p2", "Z")]), [["", "new", "Shop"], ["api", "linked", "p2", "link"]]);
  assert.deepEqual(does([folder(""), folder("api", { own: { project: "gone" } }), folder("web", { own: { other: true } })], []), [["", "new", "Shop"], ["api", "out", "gone"], ["web", "out", "dashboard"]]);
  // the name of the product is not said twice
  assert.deepEqual(does([folder(""), folder("shop-web"), folder("shop")], []).map((f) => f[2]), ["Shop", "shop-web", "Shop shop"]);
  // the group: the master's, then the one of most services, then an empty one that a cut run left, then a new one
  const group = (ids, groups) => { const folders = ids.map((g, i) => ({ rel: i ? `s${i}` : "", does: "linked", project: { id: `p${i}`, groupId: g } })); const x = planGroup({ product: "Shop", folders, groups }); return [x.id, x.joins.length, x.stays.length]; };
  assert.deepEqual(group(["a", "b", "b"], [{ id: "a", name: "A" }, { id: "b", name: "B" }]), ["a", 0, 2]);
  assert.deepEqual(group([null, "a", "b", "b"], [{ id: "a", name: "A" }, { id: "b", name: "B" }]), ["b", 1, 1]);
  assert.deepEqual(group([null, null], [{ id: "e", name: "shop", members: [] }, { id: "f", name: "Shop", members: [{}] }]), ["e", 2, 0]);
  assert.deepEqual(group([null, null], [{ id: "f", name: "Shop", members: [{}] }]), [null, 2, 0]);
});
