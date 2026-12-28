/**
 * A service that comes into the folder of a linked product later (#card1715): who hears of it, when, and above all what is not called new.
 * lib/services.mjs `newServices` finds it, lib/upkeep.mjs `laterServices` has the words.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_PATH } from "../lib/paths.mjs";
import { installHooks } from "../lib/settings.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, talkToCli, until, writeTree } from "./helpers/fixtures.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });

/** A computer on which "My product" with a backend and a website is linked, and what a person or Claude Code does there. */
async function product(folder = "My product") {
  const fake = await startFakeDashboard({ projects: [] });
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), { env } = box, at = (...rel) => path.join(box.root, folder, ...rel);
  const service = (rel, address = `https://github.com/demo-work/${path.basename(rel).replaceAll(" ", "-")}.git`) => {
    const dir = makeRepo(at(rel), env, { "package.json": "{}" });
    if (address) git(dir, env, "remote", "add", "origin", address);
    return dir;
  };
  const phd = async (cwd, ...args) => { const r = await runCli(args, { env, cwd }); return `${r.stdout}${r.stderr}`; };
  const talk = (...answers) => talkToCli(["link", "--all"], { env, cwd: at(), answers });
  service("backend"); service("website");
  assert.match(await phd(at(), "link", "--all", "--yes"), /✓ Connected as /);
  /** The start of a session. → `{ line, text }`: what the person reads, and what Claude reads */
  const start = async (cwd, more = {}) => {
    const { file } = writeTranscript(box.claudeDir, { cwd, count: 4 });
    const r = await runCli(["hook", "SessionStart"], { env: { ...env, CLAUDE_PROJECT_DIR: cwd, ...more }, cwd, input: JSON.stringify({ session_id: SESSION_A, transcript_path: file, cwd, hook_event_name: "SessionStart", source: "startup" }) });
    const said = r.stdout ? JSON.parse(r.stdout) : {};
    return { line: said.systemMessage ?? "", text: said.hookSpecificOutput?.additionalContext ?? "", ms: r.ms };
  };
  const main = fake.projects.find((p) => p.name === folder.normalize("NFC"));
  return { fake, box, env, at, service, phd, talk, start, main, tomorrow: () => updateState((s) => { delete s.projects[main.id].newAt; }, env), leftOut: () => readState(env).links[at()].leftOut };
}
const NEW = "admin panel is new in My product and is not linked on this computer yet", HERE = "this folder is not linked on this computer yet. What is written here goes to My product";
const way = (pc) => `phd link --all in ${pc.at()}`;

test("a new service is named by phd status and phd doctor in every folder of the product, and no more once it is linked", async () => {
  const pc = await product(), { at, phd, fake } = pc;
  for (const cwd of [at(), at("backend")]) assert.doesNotMatch(await phd(cwd, "status") + await phd(cwd, "doctor"), / new /, "nothing came yet");
  const panel = pc.service("admin panel");
  mkdirSync(path.join(panel, "src"));
  for (const cwd of [at(), at("website")]) assert.ok((await phd(cwd, "status")).includes(`    new         ${NEW}  → ${way(pc)}\n`), cwd);
  // in the folder itself the first line says "My product", and that is only half of the truth
  for (const cwd of [panel, path.join(panel, "src")]) assert.ok((await phd(cwd, "status")).includes(`    new         ${HERE}  → ${way(pc)}\n`), cwd);
  installHooks(pc.env, { cli: CLI_PATH });
  for (const [cwd, what] of [[at(), NEW], [panel, HERE]]) assert.ok((await phd(cwd, "doctor")).includes(`  ! ${what}. Run ${way(pc)}. It shows what it would do first\n`), cwd);

  const before = fake.requests.length;
  assert.match(await phd(at(), "link", "--all", "--yes"), /✓ admin panel +My product admin panel #proj4 · new project/);
  assert.ok(fake.requests.length > before);
  for (const cwd of [at(), panel]) assert.doesNotMatch(await phd(cwd, "status") + await phd(cwd, "doctor"), / new /);
});

test("a hint is no fault: phd doctor ends as it does without a new service", async () => {
  const pc = await product(), code = async () => (await runCli(["doctor"], { env: pc.env, cwd: pc.at() })).code;
  const without = await code();
  pc.service("admin panel");
  assert.equal(await code(), without);
});

test("only what phd link --all would link is new: no copy, no folder without a repository, nothing that belongs elsewhere", async () => {
  const pc = await product(), { at, env, phd, box } = pc, quiet = async (why) => assert.doesNotMatch(await phd(at(), "status"), / new /, why);
  writeTree(at("reports"), { "package.json": "{}" });
  await quiet("a part of the folder: it has no repository of its own");
  git(at("backend"), env, "worktree", "add", "-q", at("backend-fix"), "-b", "fix");
  await quiet("a second working copy");
  makeRepo(at("backend again"), env); git(at("backend again"), env, "remote", "add", "origin", "git@github.com:Demo-Work/backend.git");
  await quiet("a second clone, by its address");
  makeRepo(path.join(box.root, "elsewhere", "tools"), env); symlinkSync(path.join(box.root, "elsewhere", "tools"), at("tools"));
  await quiet("a link to a folder somewhere else");
  makeRepo(at("a", "b", "c", "far"), env);
  await quiet("more than three folders below");
  makeRepo(at("other"), env, { ".phd.json": JSON.stringify({ project: "p_other", url: "https://other-dashboard.example.com" }) });
  await quiet("linked to another dashboard");
  // a second clone of a repository that is linked in a folder outside the product
  const outside = makeRepo(path.join(box.root, "shared"), env); git(outside, env, "remote", "add", "origin", "https://github.com/demo-work/shared.git");
  assert.match(await phd(outside, "link", "--create", "Shared"), /wrote \.phd\.json/);
  git(makeRepo(at("shared"), env), env, "remote", "add", "origin", "https://github.com/demo-work/shared.git");
  await quiet("its project is linked to another folder of this computer");
  assert.doesNotMatch(await phd(at(), "link", "--all", "--check"), /a new project|goes to/, "and the command gives none of them a project");
  // a bench is a service like the others, also before it has a repository
  writeTree(at("shop-bench"), { "sites/apps.txt": "frappe\n", "apps/shop_api/shop_api/hooks.py": "" });
  assert.match(await phd(at(), "status"), /new +shop-bench is new in My product and is not linked on this computer yet/);
});

test("a repository inside an ordinary project is a library, and nobody hears of it", async () => {
  const pc = await product(), dir = makeRepo(path.join(pc.box.root, "alone"), pc.env, { "package.json": "{}" });
  assert.match(await pc.phd(dir, "link", "--create", "Alone"), /wrote \.phd\.json/);
  makeRepo(path.join(dir, "libs", "tables"), pc.env);
  assert.doesNotMatch(await pc.phd(dir, "status"), / new /);
  assert.equal((await pc.start(dir)).line, "");
});

test("several new ones are one sentence, and of many the first are named", async () => {
  const pc = await product();
  pc.service("admin panel"); pc.service("apps/driver app");
  assert.match(await pc.phd(pc.at(), "status"), /new +admin panel and apps\/driver app are new in My product and are not linked on this computer yet {2}→/);
  for (const name of ["c", "d", "e"]) pc.service(name);
  assert.match(await pc.phd(pc.at(), "status"), /new +admin panel, c, d and 2 more are new in My product and are not linked on this computer yet {2}→/);
});

test("a folder that the person left out is not named again, until the command runs once more", async () => {
  const pc = await product(), { at, talk, phd } = pc, named = async () => / new +\S/.test(await phd(at(), "status"));
  pc.service("admin panel");
  await phd(at(), "link", "--all", "--check");
  assert.equal(await named(), true, "a look, as Claude takes one, is no answer");
  await runCli(["link", "--all"], { env: pc.env, cwd: at() });
  assert.equal(await named(), true, "nor is it one when nobody can answer");

  assert.match((await talk("n")).stdout, /Nothing was changed\./);
  assert.deepEqual([await named(), pc.leftOut()], [false, { "admin panel": null }]);
  assert.doesNotMatch(await phd(at("admin panel"), "status"), / new /);
  pc.service("landing page");
  assert.match(await phd(at(), "status"), /new +landing page is new in My product/, "one that came after that is");

  const r = await talk("1", "-", "y");
  assert.match(r.stdout, /admin panel +left out: as you chose, for this time[\s\S]*✓ landing page/);
  assert.deepEqual([await named(), pc.leftOut()], [false, { "admin panel": null }]);
  assert.match(await phd(at(), "link", "--all", "--yes"), /✓ admin panel/, "left out for that time only");
  assert.deepEqual([await named(), pc.leftOut()], [false, {}]);

  // who takes the link away has decided too
  assert.match(await phd(at("admin panel"), "link", "--unlink"), /Unlinked/);
  assert.deepEqual([await named(), typeof pc.leftOut()["admin panel"]], [false, "string"], "with the day, so phd link --all leaves it out too");
});

test("a folder that the run could not link is still new", async () => {
  const pc = await product();
  pc.service("admin panel");
  pc.fake.failNext.push({ match: /POST \/api\/projects$/, status: 500, times: 1 });
  assert.match(await pc.phd(pc.at(), "link", "--all", "--yes"), /✗ admin panel/);
  assert.match(await pc.phd(pc.at(), "status"), /new +admin panel is new/);
});

test("the start of a session says it to the person once a day, from any folder of the product, and asks the dashboard nothing for it", async () => {
  const pc = await product(), { at, start, fake } = pc, asked = () => { const out = fake.requests.map((q) => `${q.method} ${q.path}`).filter((q) => /GET|installed/.test(q) && !/docs|accounts/.test(q)); fake.reset(); return out; };
  assert.equal((await start(at())).line, "");
  asked(); await start(at()); const usual = asked();
  pc.service("admin panel");
  const line = `PhD Engineer: ${NEW}. Run ${way(pc)}. It shows what it would do first.`;
  assert.equal((await start(at("website"))).line, line, "also when an earlier session of that day found nothing");
  assert.equal((await start(at())).line, "", "once a day for the whole product");
  pc.tomorrow(); fake.reset();
  assert.equal((await start(at())).line, line);
  assert.deepEqual(asked(), usual);
  // it was put right, and the next one is news on the same day
  await pc.phd(at(), "link", "--all", "--yes");
  assert.equal((await start(at())).line, "");
  pc.service("landing page");
  assert.match((await start(at("admin panel"))).line, /^PhD Engineer: landing page is new in My product/);
});

test("in the folder of the new service Claude is told at every start where its cards go, and that a person says yes", async () => {
  const pc = await product(), { at, start } = pc, panel = pc.service("admin panel");
  const note = `admin panel is new in My product and is not linked on this computer yet. Cards, log entries and memory that you write here go to My product.`;
  for (const cwd of [panel, panel]) {
    const { text } = await start(cwd);
    assert.ok(text.includes(note), text);
    assert.ok(text.includes(`phd link --all --check in ${at()}`));
    assert.match(text, /Never answer y for them, and never use --yes\./);
  }
  for (const cwd of [at(), at("backend")]) assert.doesNotMatch((await start(cwd)).text, /is not linked on this computer yet/, "work there goes where it belongs");
  await pc.talk("n");
  assert.doesNotMatch((await start(panel)).text, /is not linked on this computer yet/, "the person has decided");
});

test("a service that a colleague linked on another computer is new here, and nobody hears that it has no project", async () => {
  const pc = await product(), { at, phd, start, fake } = pc, words = /payments is new in My product and is not linked on this computer yet/;
  fake.projects.push({ id: "p_payments", ref: "proj77", name: "Payments", repoUrl: "https://github.com/demo-work/payments.git" });
  const panel = pc.service("payments"), line = (await start(at())).line, { text } = await start(panel), status = await phd(panel, "status");
  assert.match(line, words); assert.match(text, words); assert.match(status, /new +this folder is not linked on this computer yet\. What is written here goes to My product/);
  assert.doesNotMatch(line + text + status, /no project/);
  assert.match(await phd(at(), "link", "--all", "--check"), /payments +goes to Payments #proj77/);
});

test("a slow Git costs the line, never the brief, and it is said at the next start", async () => {
  const pc = await product(), { at, start } = pc, bin = path.join(pc.box.root, "slow"), real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);
  const { text } = await start(at());
  pc.service("admin panel");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *git-common-dir*) sleep 3;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  assert.deepEqual({ ...await start(at(), { PATH: `${bin}${path.delimiter}${process.env.PATH}`, PHD_HOOK_BUDGET_MS: "1500" }), ms: 0 }, { line: "", text, ms: 0 });
  assert.match((await start(at())).line, /admin panel is new/);
});

test("where phd cannot write, as on a full disk, a new service costs the line and never the brief", { skip: process.platform === "win32" || process.getuid() === 0 }, async () => {
  const pc = await product(), { at, start } = pc, { configDir } = pc.box;
  const { text } = await start(at());
  const panel = pc.service("admin panel");
  chmodSync(configDir, 0o500);
  try {
    assert.deepEqual({ ...await start(at()), ms: 0 }, { line: "", text, ms: 0 });
    assert.match((await start(panel)).text, /is not linked on this computer yet/, "and Claude hears all the same where its cards go");
  } finally { chmodSync(configDir, 0o700); }
  assert.match((await start(at())).line, /admin panel is new/);
});

/** What the start of a session asks the disk (`helpers/disk.mjs`). */
const onDisk = (more) => ({ NODE_OPTIONS: `--import=${new URL("helpers/disk.mjs", import.meta.url).href}`, PHD_DISK: JSON.stringify(more) });

test("a disk that does not answer costs the line, never the brief: the look begins when the brief is here", async () => {
  const pc = await product(), { at, start, fake } = pc;
  const { text } = await start(at());
  pc.service("admin panel");
  fake.slowPaths.set("/api/agent/briefing", 500);      // as from a dashboard on the internet
  // one question about the new folder takes longer than the hook has, and phd does nothing else meanwhile
  const r = await start(at(), { ...onDisk({ slow: at("admin panel"), ms: 2500 }), PHD_HOOK_BUDGET_MS: "2400" });
  assert.deepEqual([r.text, r.line], [text, ""]);
});

test("the start of a session reads each .phd.json below once, and asks Git about new folders only when somebody hears of it", async () => {
  const pc = await product(), { at, start, box } = pc, log = path.join(box.root, "disk.log"), bin = path.join(box.root, "bin"), asked = path.join(box.root, "git.log");
  const real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);
  mkdirSync(bin); writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> "${asked}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const look = async (cwd) => {
    for (const f of [log, asked]) rmSync(f, { force: true });
    const said = await start(cwd, { ...onDisk({ at: at(), log }), PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    const hook = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((l) => l.command.startsWith("hook SessionStart"));
    return { ...said, ...hook, git: existsSync(asked) && /git-common-dir/.test(readFileSync(asked, "utf8")) };
  };
  for (const name of ["one", "two"]) pc.service(name);
  assert.match(await pc.phd(at(), "link", "--all", "--yes"), /✓ two/);
  for (const cwd of [at(), at("one")]) {
    await start(cwd);
    const { read, asked: n } = await look(cwd);
    for (const rel of ["backend", "website", "two"]) assert.equal(read[at(rel, ".phd.json")], 1, `${rel}, from ${cwd}`);
    assert.ok(n < 120, `${n} questions from ${cwd}`);
  }
  const { looked } = await look(at());
  for (let i = 0; i < 60; i++) mkdirSync(at("pictures", `trip ${i}`), { recursive: true });
  const more = (await look(at())).looked - looked;
  assert.ok(more >= 60 && more < 80, `one look into each folder without a repository, and not ${more} for 61`);
  const panel = pc.service("admin panel");
  assert.deepEqual([(await look(at())).git, (await look(at())).git], [true, false], "the person hears it once a day");
  assert.match((await look(panel)).text, /admin panel is new/, "and Claude in the new folder at every start");
});

test("a name that the Finder stored as two signs: what a person left out stays left out, and the folder has one entry here", { skip: process.platform !== "darwin" && "only the disk of a Mac opens one folder under both spellings" }, async () => {
  const [cafe, forest] = ["Café", "forêt"].map((name) => name.normalize("NFD"));
  const pc = await product(cafe), { at, start, env } = pc, given = (...rel) => at(...rel).normalize("NFC");      // as Claude Code names it
  const line = async (cwd) => (await start(cwd)).line.normalize("NFC");
  assert.notEqual(given(), at());
  pc.service(forest, "https://github.com/demo-work/foret.git");
  assert.match(await line(given()), /forêt is new in Café/);
  assert.match((await start(given(forest))).text, /is not linked on this computer yet/);
  assert.match((await pc.talk("n")).stdout, /Nothing was changed/);
  assert.equal(await line(given()), "");
  assert.doesNotMatch((await start(given(forest))).text, /is not linked on this computer yet/);
  assert.deepEqual(Object.keys(readState(env).links).filter((root) => root.normalize("NFC") === given()), [at()]);
});

test("phd setup --update names a new service once, whichever folders of the product it goes through", async () => {
  const pc = await product();
  installHooks(pc.env, { cli: CLI_PATH });
  assert.doesNotMatch(await pc.phd(pc.at(), "setup", "--update"), / new /);
  pc.service("admin panel");
  const out = await pc.phd(pc.at(), "setup", "--update");
  assert.equal(out.split(NEW).length, 2, out);
  assert.ok(out.includes(`  ! ${NEW}.\n    Run ${way(pc)}. It shows what it would do first`), out);
});

test("a service that got another name: the start of a session in it tells the dashboard the new place, also for the table of the services", async () => {
  const pc = await product(), { at, start, phd, fake } = pc, project = JSON.parse(readFileSync(at("website", ".phd.json"), "utf8")).project;
  const place = () => fake.requests.filter((q) => q.path === `/api/projects/${project}/git/snapshot`).at(-1)?.body.repos[0].root;
  assert.equal(place(), at("website"));
  renameSync(at("website"), at("shop"));
  await start(at("shop"));
  await until(() => place() === at("shop"));
  assert.match(await phd(at(), "link", "--all", "--yes"), /shop[\s\S]*gitignore leaves out shop too/);
  assert.equal(place(), at("shop"));
});

test("without state.json nothing breaks, and a service that moved or got another name is no new one", async () => {
  const pc = await product(), { at, phd } = pc;
  renameSync(at("backend"), at("api"));
  mkdirSync(at("services")); renameSync(at("website"), at("services", "website"));
  for (const cwd of [at(), at("api"), at("services", "website")]) assert.doesNotMatch(await phd(cwd, "status"), / new /, cwd);
  cpSync(at("api"), at("api copy"), { recursive: true });
  assert.doesNotMatch(await phd(at(), "status"), / new /, "a copied folder names its project already");
  pc.service("admin panel");
  rmSync(path.join(pc.box.configDir, "state.json"));
  for (const cwd of [at(), at("api"), at("admin panel")]) assert.match(await phd(cwd, "status"), /this folder/);
  assert.match(JSON.parse(readFileSync(at("api", ".phd.json"), "utf8")).project, /^p_/);
});
