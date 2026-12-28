/**
 * `phd unlink`: what was linked by mistake is taken out again (#card1716).
 *
 * Two things matter most, and have a test for every way that leads there: nothing of the person's own is touched, and no project that holds
 * work goes to the Bin.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { createApi } from "../lib/api.mjs";
import { removeEmptyDocs, setupDocs, syncDocs } from "../lib/documentation.mjs";
import { runWorker } from "../lib/hooks.mjs";
import { applySop, hasSop, importedIn, removeSop } from "../lib/sop.mjs";
import { updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { CLI, cleanup, git, makeRepo, runCli, sandbox, talkToCli, writeTree } from "./helpers/fixtures.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });

/** Every file and folder below, with its bytes: "nothing changed" is two of these that are the same. */
function photo(dir, rel = "", out = {}) {
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const at = path.join(rel, e.name);
    if (e.isDirectory()) { out[`${at}/`] = ""; photo(dir, at, out); }
    else out[at] = e.isFile() ? readFileSync(path.join(dir, at), "latin1") : "a link";
  }
  return out;
}

/** The same without what Git keeps for itself. */
const files = (dir) => Object.fromEntries(Object.entries(photo(dir)).filter(([rel]) => !/(^|\/)\.git\//.test(rel)));
const writes = (fake) => fake.requests.filter((q) => q.method !== "GET").map((q) => `${q.method} ${q.path}`);

async function computer(projects = []) {
  const fake = await startFakeDashboard({ projects });
  fake.knowsFolders = true;
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), at = (...rel) => path.join(box.root, ...rel);
  return {
    fake, box, at, env: box.env,
    phd: (cwd, ...args) => runCli(args, { env: box.env, cwd }),
    talk: (cwd, answers, ...args) => talkToCli(["unlink", ...args], { env: box.env, cwd, answers }),
    state: () => JSON.parse(readFileSync(path.join(box.configDir, "state.json"), "utf8")),
    named: (name) => fake.projects.find((p) => p.name === name),
    places: () => Object.fromEntries([...fake.devices.values()].flatMap((d) => Object.entries(d.paths))),
  };
}
/** A product with four services, linked with `phd link --all`. `before`: every file as it was until then. */
async function product() {
  const pc = await computer(), top = pc.at("My product");
  for (const [name, address] of [["backend", "demo-work/backend"], ["old website", "demo-shop/old-website"], ["playground", null], ["website", "demo-shop/website"]]) {
    const dir = makeRepo(path.join(top, name), pc.env, { "package.json": "{}", "src/a.js": "export const a = 1;\n" });
    if (address) git(dir, pc.env, "remote", "add", "origin", `https://github.com/${address}.git`);
  }
  writeTree(top, { "backend/CLAUDE.md": "# Backend\n\nTabs, never spaces.\n", "website/phd documentation/dev documentation/plan.md": "# Plan\n" });
  const before = files(top), r = await pc.phd(top, "link", "--all", "--yes");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  pc.fake.docs.clear();      // the tests that are about pages put their own there
  pc.fake.requests.length = 0;
  return { ...pc, top, before, folder: (name) => path.join(top, name) };
}
/** Without the line breaks of a narrow terminal. */
const flat = (r) => r.stdout.replace(/\s+/g, " ");
const below = (all, name) => Object.fromEntries(Object.entries(all).filter(([rel]) => rel.startsWith(`${name}/`)));

const RULES = { sopMarkdown: "<!-- Managed by the PhD Engineer dashboard (phd). Edit the SOP there, not here — this file is rewritten. -->\n# Rules\n", sopHash: "h1" };

test("what phd wrote into a folder is told from what the person wrote", () => {
  const { root, env } = sandbox(), at = (rel) => path.join(root, rel);
  // a CLAUDE.md that phd made alone, one with lines of the person around the block, and the one in .claude
  for (const [name, files, rest] of [
    ["alone", {}, [["CLAUDE.md", ""]]],
    ["mine", { "CLAUDE.md": "# Mine\n\nTabs, never spaces.\n" }, [["CLAUDE.md", "# Mine\n\nTabs, never spaces.\n"]]],
    ["nested", { ".claude/CLAUDE.md": "# Mine\n" }, [[path.join(".claude", "CLAUDE.md"), "# Mine\n"]]],
  ]) {
    const repo = makeRepo(at(name), env, { "a.js": "", ...files });
    applySop(repo, "p_1", RULES, env);
    assert.equal(hasSop(repo), true);
    assert.deepEqual(importedIn(repo).map((x) => [x.rel, x.rest]), rest, name);
  }
  // Git on Windows writes other line ends into the same file
  const windows = path.join(at("mine"), "CLAUDE.md"), crlf = (text) => text.replace(/\n/g, "\r\n");
  writeFileSync(windows, crlf(readFileSync(windows, "utf8")));
  assert.deepEqual(importedIn(at("mine")).map((x) => x.rest), [crlf("# Mine\n\nTabs, never spaces.\n")]);
  // the person went on writing at the end of the file, which is right below the block: the empty line above it keeps two paragraphs apart
  const longer = makeRepo(at("longer"), env, { "CLAUDE.md": "One paragraph.\n" });
  for (const [end, rest] of [["\n", "One paragraph.\n\nAnother one.\n"], ["\r\n", "One paragraph.\r\n\r\nAnother one.\r\n"]]) {
    writeFileSync(path.join(longer, "CLAUDE.md"), "One paragraph.\n");
    applySop(longer, "p_1", RULES, env);
    writeFileSync(path.join(longer, "CLAUDE.md"), (readFileSync(path.join(longer, "CLAUDE.md"), "utf8") + "Another one.\n").replace(/\n/g, end));
    assert.deepEqual(importedIn(longer).map((x) => x.rest), [rest]);
  }
  // somebody put a text of their own in that place: it is not the file that phd wrote
  writeFileSync(at("mine/.phd/SOP.md"), "# My own rules\n");
  assert.equal(hasSop(at("mine")), false);
  removeSop(at("mine"));
  assert.equal(readFileSync(at("mine/.phd/SOP.md"), "utf8"), "# My own rules\n");
});

test("of the documentation only the folders go that phd made and that hold nothing", () => {
  const { root } = sandbox(), at = (...rel) => path.join(root, ...rel), DOCS = "phd documentation";
  const made = (name) => { mkdirSync(at(name)); setupDocs(at(name)); return at(name); };
  const empty = made("empty");
  assert.equal(removeEmptyDocs(empty, { look: true }), true);
  assert.deepEqual(readdirSync(path.join(empty, DOCS)).length, 2, "a look takes nothing away");
  assert.equal(removeEmptyDocs(empty), true);
  assert.deepEqual(readdirSync(empty), []);
  assert.equal(removeEmptyDocs(empty), false, "a second time there is nothing left to do");

  // a page keeps the folders it lies in, and the empty one beside it goes
  const page = made("page");
  writeTree(page, { [`${DOCS}/dev documentation/plan.md`]: "# Plan\n" });
  removeEmptyDocs(page);
  assert.deepEqual(photo(page), { [`${DOCS}/`]: "", [`${DOCS}/dev documentation/`]: "", [`${DOCS}/dev documentation/plan.md`]: "# Plan\n" });

  // an empty folder of the person's stays, and so does the one around it
  const own = made("own");
  mkdirSync(path.join(own, DOCS, "user documentation", "ideas"));
  removeEmptyDocs(own);
  assert.deepEqual(Object.keys(photo(own)), [`${DOCS}/`, `${DOCS}/user documentation/`, `${DOCS}/user documentation/ideas/`]);

  // never through a link: the folders behind it are somewhere else
  const away = made("away"), linked = at("linked");
  mkdirSync(linked);
  symlinkSync(path.join(away, DOCS), path.join(linked, DOCS));
  assert.equal(removeEmptyDocs(linked), false);
  assert.equal(readdirSync(path.join(away, DOCS)).length, 2);
});

test("in the folder of a product it shows the linked folders, and nothing changes before the answer", async () => {
  const { box, fake, phd, talk, top, folder } = await product(), before = photo(box.root);
  const list = [/My product has 5 linked folders\n/, /\n +1  backend +is linked to My product backend #proj1 +github\.com\/demo-work\/backend\n/, /\n +2  old website +is linked to My product old website #proj2 /, /\n +3  playground +is linked to [^\n]+ no address on GitHub yet\n/, /\n\n +0  This folder +is linked to My product #proj5\n/];
  const look = await phd(top, "unlink", "--check");
  assert.equal(look.code, 0, look.stderr);
  for (const line of list) assert.match(look.stdout, line);
  assert.match(look.stdout, /This was only a look\. Nothing was changed\. To choose one: phd unlink\n/);

  for (const [answers, args = []] of [[[""]], [["no"]], [["7", "2 9", "backend", ""]], [["2", ""]], [["2,3", "4", "0", ""]], [["2", "1", "n"]], [["2", "1", "what", ""]], [["all", "3", "n"]], [["1"], ['old website']], [[""], ["--bin", "old website"]]]) {
    const r = await talk(top, answers.length === 1 && args[0] === "old website" ? ["1", "n"] : answers, ...args);
    assert.deepEqual([r.code, r.unasked, r.stderr], [0, 0, ""], r.stdout);
    assert.match(r.stdout, /\n {2}Nothing was changed\.\n\n$/);
  }
  // nobody can answer: the words to add are named, and they are the ones that work
  for (const [cwd, args, words] of [
    [top, [], /phd does not know which folders you mean\n +fix: name them, such as phd unlink "backend"/],
    [top, ["--yes", "--bin"], /phd does not know which folders you mean/],
    [top, ["old website"], /nobody can answer here\n +fix: phd unlink "old website" --yes --bin\n +phd unlink "old website" --yes --keep\n +phd unlink "old website" --yes --here\n/],
    [top, ["old website", "--yes"], /Say what happens with the project\n +fix: phd unlink "old website" --yes --bin/],
    [folder("old website"), [], /nobody can answer here\n +fix: phd unlink --yes --bin\n/],
    [folder("old website"), ["--keep"], /nobody can answer here\n +fix: phd unlink --yes --keep\n/],
    [top, ["--bin", "--keep"], /--bin and --keep are two answers to one question/],
    [top, ["--check", "--yes"], /Use one of them/],
    [top, ["admin panel"], /No linked folder here is called "admin panel"\. Nothing was changed\n +fix: one of these: "backend", "old website", "playground" and "website"/],
    [top, ["-all"], /phd unlink does not know "-all"/],
    [top, ["--al"], /unknown option --al/],
  ]) {
    const r = await phd(cwd, "unlink", ...args);
    assert.equal(r.code, 1, args.join(" ") + r.stdout);
    assert.match(r.stderr, words, args.join(" "));
  }
  assert.deepEqual(photo(box.root), before, "not a byte, in the folders or in the home folder");
  assert.deepEqual(writes(fake), []);
});

test("a mistake: the project goes to the Bin, and the folder is as it was before", async () => {
  const { fake, talk, top, folder, before, state, named, places } = await product(), old = named("My product old website"), play = named("My product playground");
  const r = await talk(top, ["2, 3", "1", "y"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), /What happens with the 2 projects\? 1 It was a mistake: delete the projects too\. They move to the Bin for 30 days 2 Keep the projects, and take them out of My product 3 Change nothing in the dashboard\. Only this computer lets go of the folders /);
  assert.match(flat(r), / 2 old website My product old website #proj2 moves to the Bin, for everybody 3 playground My product playground #proj3 moves to the Bin, for everybody /);
  assert.match(flat(r), /phd removes what it made in old website and playground: \.phd\.json, \.phd\/SOP\.md, CLAUDE\.md and the empty folders of phd documentation\. Your files stay as they are\./);
  assert.match(r.stdout, /✓ old website +unlinked, and My product old website #proj2 is in the Bin\n/);
  assert.deepEqual(fake.bin.map((p) => p.name), ["My product old website", "My product playground"]);
  assert.deepEqual(fake.projects.map((p) => p.name).sort(), ["My product", "My product backend", "My product website"]);
  for (const name of ["old website", "playground"]) assert.deepEqual(below(files(top), name), below(before, name), `${name} is as it was`);
  assert.ok(existsSync(path.join(folder("old website"), ".git")));
  // the computer has forgotten them, and the others are as they were
  for (const p of [old, play]) assert.equal(places()[p.id], undefined);
  for (const p of [old, play]) assert.equal(state().projects[p.id], undefined);
  assert.deepEqual(Object.keys(state().links).map((l) => path.relative(top, l)).sort(), ["", "backend", "website"]);
  // before the project goes, its folder leaves Devices: after that the dashboard would not know it
  assert.deepEqual(writes(fake).filter((w) => w.includes(old.id) || w.includes("agent/link")).slice(0, 2), ["POST /api/agent/link", `DELETE /api/projects/${old.id}`]);
});

test("the question names the days that the owner chose for the Bin, and none that phd does not know", async () => {
  const { fake, phd, folder } = await product();
  for (const [days, words] of [[7, "to the Bin for 7 days (--bin)"], [1, "to the Bin for 1 day (--bin)"], [0, "to the Bin (--bin)"], [null, "to the Bin (--bin)"]]) {
    fake.binDays = days;
    const r = await phd(folder("playground"), "unlink", "--check");
    assert.equal(r.code, 0, r.stderr);
    assert.ok(flat(r).includes(` 1 It was a mistake: delete the project too. It moves ${words} 2 Keep the project`), `${days}: ${flat(r)}`);
  }
});

test("the project is kept and leaves the group, or nothing changes in the dashboard", async () => {
  const { fake, phd, top, folder, before, named, places } = await product(), page = named("My product website"), back = named("My product backend");
  let r = await phd(top, "unlink", "website", "--yes", "--keep");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /My product website #proj4 leaves the group My product, for everybody, and stays in Projects/);
  assert.deepEqual([page.groupId, page.groupRole], [null, null]);
  assert.deepEqual(below(files(top), "website"), { "website/": "", "website/package.json": "{}", "website/src/": "", "website/src/a.js": "export const a = 1;\n", "website/phd documentation/": "", "website/phd documentation/dev documentation/": "", "website/phd documentation/dev documentation/plan.md": "# Plan\n" }, "the page of the person stays, and the empty folder beside it goes");

  const { groupId } = back;
  r = await phd(folder("backend"), "unlink", "--yes", "--here");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /backend is linked to My product backend #proj1, in the group My product\.[\s\S]*My product backend #proj1 stays as it is in the dashboard/);
  assert.match(r.stdout, /the lines of phd in CLAUDE\.md/);
  assert.match(r.stdout, /Claude in this folder then works with the rules of My product #proj5, the project of the folder around it\./);
  assert.equal(back.groupId, groupId);
  assert.deepEqual(below(files(top), "backend"), below(before, "backend"), "CLAUDE.md has the lines of the person, to the last byte");
  assert.deepEqual([places()[page.id], places()[back.id], fake.bin.length], [undefined, undefined, 0]);
});

test("no project with work in it goes to the Bin, and none that phd is not sure of", { timeout: 120_000 }, async () => {
  const pc = await product(), { fake, box, phd, talk, top, folder, named } = pc, old = named("My product old website"), before = photo(top), here = folder("old website");
  const place = { deviceId: "dev_other_1", computer: "alex@home-mac", path: here };
  const cases = [
    [{ cards: 214 }, /My product old website #proj2 holds 214 cards\. It stays\. To delete it, open Projects in the dashboard\./], [{ cards: 1, notes: 2, steps: 1 }, /holds 1 card, 2 notes and 1 step of the SOP that is not a standard one\. It stays\./],
    [{ notes: 1 }, /holds 1 note\./], [{ steps: 3 }, /holds 3 steps of the SOP that are not standard ones\./], [{ memory: 1 }, /holds 1 entry in Memory\./], [{ roadmap: 2 }, /holds 2 entries in the Roadmap\./], [{ files: 5 }, /holds 5 files\./], [{ texts: 1 }, /holds 1 text such as its description\./], [{ other: 2 }, /holds 2 things that somebody set up, such as a board or an icon\./], [{ other: undefined }, /cannot say what is in/],
    [{ sheets: 1 }, /holds 1 thing that phd does not know\./], [{ sheets: ["one"] }, /holds things that phd does not know\./],      // a dashboard that comes later counts more
    [{ pages: 2 }, /holds 2 pages or pictures that this folder does not have\./],
    [{ folders: [place] }, /My product old website #proj2 is linked on alex@home-mac too\. It stays\./], [{ folders: [{ path: here }] }, /is linked on another computer too\./],
    [{ conversations: undefined }, /cannot say what is in/], [{ log: undefined }, /cannot say what is in/], [{ cards: undefined }, /This dashboard cannot say what is in My product old website #proj2\. It stays\./], [{ folders: undefined }, /cannot say what is in/], [{ cards: "3" }, /cannot say what is in/],
    [null, /cannot say what is in/],                                   // a dashboard from before the question
  ];
  for (const [counts, why] of cases) {
    const what = JSON.stringify(counts), holds = fake.holds;
    if (counts?.pages) fake.docs = new Map(["a", "b"].map((n) => [n, { id: n, path: `dev documentation/${n}.md`, hash: "0".repeat(64), updatedAt: "2026-12-28T00:00:00.000Z" }]));
    if (counts) holds.set(old.id, counts); else fake.holds = null;
    // at the question: the first answer is not there, 1 is no way to it, and the reason stands beside
    const r = await talk(here, ["1", ""]);
    assert.deepEqual([r.code, r.unasked], [0, 0], what);
    assert.match(flat(r), why, what);
    assert.doesNotMatch(r.stdout, /move[s]? to the Bin too/, what);
    assert.match(flat(r), / 2 Keep the project, and take it out of My product 3 Change nothing/, what);
    // in a script: it is refused as a whole
    for (const args of [["--yes", "--bin"], ["--check", "--bin"]]) {
      const no = await phd(here, "unlink", ...args);
      assert.equal(no.code, 1, what);
      assert.match(no.stdout, why, what);
      assert.match(no.stderr, /Nothing was changed\. The Bin is not for a project with work in it, or one that is linked somewhere else\n +fix: phd unlink --keep\n +phd unlink --here\n/, what);
    }
    fake.holds = holds; holds.clear(); fake.docs = new Map();
  }
  // one of two holds work: the answer is for both, so it is not there, and the way to it is named
  fake.holds.set(old.id, { cards: 3 });
  const two = await talk(top, ["2 3", ""]);
  assert.match(flat(two), /#proj2 holds 3 cards\. It stays\. To delete it, open Projects in the dashboard\. To move the other one to the Bin, start again without old website\./);
  assert.equal((await phd(top, "unlink", "--all", "--yes", "--bin")).code, 1);
  assert.deepEqual(photo(top), before);
  assert.deepEqual([writes(fake), fake.bin], [[], []]);

  // a second clone on this computer has the project too
  fake.holds.clear();
  const clone = makeRepo(pc.at("clone"), box.env);
  assert.equal((await phd(clone, "link", "--project", "proj2")).code, 0);
  assert.match(flat(await talk(here, [""])), /is linked to [^ ]+clone on this computer too\. It stays\./);
  assert.equal((await phd(here, "unlink", "--yes", "--bin")).code, 1);
  assert.equal(fake.bin.length, 0);
});

test("work that comes while the person reads the question keeps the project", async () => {
  const { fake, talk, phd, top, named, places } = await product(), old = named("My product old website"), play = named("My product playground"), before = files(top);
  // the first count is before the question, the second one right before the project goes
  let counted = 0;
  const { get } = fake.holds;
  fake.holds.get = (id) => (id === old.id && ++counted > 1 ? { cards: 1 } : get.call(fake.holds, id));
  const r = await talk(top, ["2 3", "1", "y"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /✗ old website +My product old website #proj2 holds 1 card\. So the project stays\. The folder is still linked\n +✓ playground +unlinked/);
  assert.match(r.stderr, /1 of 2 folders is done\n +fix: run phd unlink again/);
  assert.deepEqual([fake.bin.map((p) => p.id), below(files(top), "old website"), places()[old.id]], [[play.id], below(before, "old website"), path.join(top, "old website")]);
  delete fake.holds.get;
  assert.equal((await phd(top, "unlink", "old website", "--yes", "--here")).code, 0);
});

test("pages that the folder has too do not keep the project, and they stay here", async () => {
  const { fake, talk, top, folder, named } = await product(), web = named("My product website"), file = "website/phd documentation/dev documentation/plan.md";
  const page = (hash) => new Map([["d1", { id: "d1", path: "dev documentation/plan.md", hash, updatedAt: "2026-12-28T00:00:00.000Z" }]]);
  fake.docs = page(createHash("sha256").update("# Another plan\n").digest("hex"));
  assert.match(flat(await talk(folder("website"), [""])), /holds 1 page or picture that this folder does not have\./, "the same page with other words");
  fake.docs = page(createHash("sha256").update("# Plan\n").digest("hex"));
  fake.holds.set(web.id, { pages: 2 });      // a page about one app of a bench: the dashboard counts it, and its list for the sync leaves it out
  const left = await talk(folder("website"), ["1", ""]);
  assert.match(flat(left), /My product website #proj\d+ holds 1 page or picture that this folder does not have\. It stays\./, "a page that the list leaves out");
  assert.doesNotMatch(left.stdout, /delete the project too/);
  fake.holds.set(web.id, { log: 3 });        // what somebody asked Claude in the folder, and what Claude did: no work that is lost, but it goes along
  fake.sessions.set("s_12345678", { projectId: web.id }); fake.sessions.set("s_22345678", { projectId: web.id });
  const r = await talk(folder("website"), ["1", "y"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), /moves to the Bin, for everybody, with 1 page that this folder has too and 3 entries in Activity\. Its 2 conversations with Claude stay in the dashboard /);
  assert.deepEqual([fake.bin.map((p) => p.id), readFileSync(path.join(top, file), "utf8")], [[web.id], "# Plan\n"]);
});

test("a folder whose link came with Git, and that this computer never reported, can be taken out with its project", async () => {
  const { fake, phd, folder, named, places } = await product(), old = named("My product old website"), here = folder("old website"), link = readFileSync(path.join(here, ".phd.json"));
  assert.equal((await phd(here, "unlink", "--yes", "--here")).code, 0);
  writeFileSync(path.join(here, ".phd.json"), link);      // git checkout, or a fresh clone
  assert.equal(places()[old.id], undefined);
  const r = await phd(here, "unlink", "--yes", "--bin");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual([fake.bin.map((p) => p.id), existsSync(path.join(here, ".phd.json"))], [[old.id], false]);
});

test("a run that is cut off at any moment is finished by the next one, and nothing is done twice", { timeout: 300_000 }, async () => {
  const pattern = await computer(), names = ["old website", "website"];
  for (const name of names) makeRepo(pattern.at("Shop", name), pattern.env, { "src/a.js": "export const a = 1;\n" });
  writeTree(pattern.at("Shop"), { "website/CLAUDE.md": "# Website\n" });
  /** One computer like the pattern, linked. `cutAt`: the write at which `phd unlink` is killed. */
  const world = async (choice, cutAt, when) => {
    const pc = await computer(), top = pc.at("Shop");
    cpSync(pattern.at("Shop"), top, { recursive: true });
    const linked = await pc.phd(top, "link", "--all", "--yes");
    assert.equal(linked.code, 0, linked.stdout + linked.stderr);
    pc.fake.docs.clear();
    pc.fake.requests.length = 0;
    let n = 0;
    const ended = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, "unlink", ...names, "--yes", `--${choice}`], { env: pc.env, cwd: top, stdio: "ignore" });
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
  const before = files(pattern.at("Shop")), cases = [];
  for (const [choice, least] of [["bin", 4], ["keep", 4], ["here", 2]]) {
    const whole = await world(choice, 0);
    assert.equal(whole.ended, 0);
    assert.equal(whole.n, least, `${choice}: ${writes(whole.fake)}`);
    for (let i = 1; i <= whole.n; i++) cases.push([choice, i, "before"], [choice, i, "after"]);
  }
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c = cases.shift(); c; c = cases.shift()) {
      const [choice, n, when] = c, { fake, phd, top, ended, places, state } = await world(choice, n, when), at = `${choice}: cut ${when} write ${n}`;
      assert.equal(ended, "SIGKILL", at);
      // the same words once more, as a person does it with the arrow key
      const again = await phd(top, "unlink", ...names, "--yes", `--${choice}`);
      assert.equal(again.code, 0, `${at}\n${again.stdout}${again.stderr}`);
      for (const name of names) assert.deepEqual(below(files(top), name), below(before, name), `${at}: ${name}`);
      assert.deepEqual(Object.keys(places()).length, 1, `${at}: only the folder of the product is in Devices`);
      assert.deepEqual(Object.keys(state().links), [top], at);
      const shops = [...fake.projects, ...fake.bin].filter((p) => p.name !== "Shop");
      assert.deepEqual(fake.bin.map((p) => p.name).sort(), choice === "bin" ? ["Shop old website", "Shop website"] : [], at);
      assert.deepEqual(shops.map((p) => !!p.groupId), [choice !== "keep", choice !== "keep"], at);
      const third = await phd(top, "unlink", ...names, "--yes", `--${choice}`);
      assert.equal(third.code, 1, at);
      assert.match(third.stderr, /old website and website are not linked\. Nothing was changed/, at);
    }
  }));
});

test("a dashboard that does not answer or refuses leaves the folder as it is", async () => {
  const { fake, phd, top, folder, box } = await product(), before = photo(top), here = folder("old website");
  const states = {
    "a token that may only read": [() => { fake.readOnly = true; }, () => { fake.readOnly = false; }, /only read|"write" permission/],
    "a token that is not valid": [() => { fake.tokens.clear(); }, () => { fake.tokens.add(TEST_TOKEN); }, /phd login/],
    "a server with a fault": [() => { fake.failNext.push({ match: /agent\/link|projects\/p/, status: 500, body: { error: "a fault" }, times: 50 }); }, () => { fake.failNext.length = 0; }, /a fault|500/],
  };
  for (const [state, [begin, end, says]] of Object.entries(states)) {
    for (const choice of ["--bin", "--keep", "--here"]) {
      begin();
      const r = await phd(here, "unlink", "--yes", choice);
      end();
      assert.equal(r.code, 1, `${state} ${choice}: ${r.stdout}`);
      assert.match(r.stdout + r.stderr, says, `${state} ${choice}`);
      if (/✗ old website/.test(r.stdout)) assert.match(r.stderr, /✗ old website is not unlinked\n +fix: run phd unlink again/, `${state} ${choice}`);
      assert.doesNotMatch(r.stdout + r.stderr, /node:|at async|\.mjs/, state);
      assert.deepEqual(photo(top), before, `${state} ${choice}: nothing on the disk`);
    }
  }
  const away = await runCli(["unlink", "--yes", "--here"], { env: { ...box.env, PHD_URL: "http://127.0.0.1:9" }, cwd: here });
  assert.equal(away.code, 1);
  assert.deepEqual(photo(top), before);
  assert.equal(fake.bin.length, 0);
  assert.equal(fake.projects.filter((p) => p.groupId).length, 5);
});

test("one folder that cannot be done does not stop the others", { skip: process.getuid?.() === 0 && "root may write everywhere" }, async () => {
  const { fake, phd, top, folder, named } = await product(), locked = folder("old website"), linkFile = path.join(folder("playground"), ".phd.json");
  chmodSync(locked, 0o555);
  renameSync(linkFile, path.join(folder("playground"), "mine.json"));
  symlinkSync("mine.json", linkFile);
  const shape = photo(top);
  const r = await phd(top, "unlink", "old website", "playground", "website", "--yes", "--keep");
  chmodSync(locked, 0o755);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(flat(r), /✗ old website phd may not change anything in this folder\. It belongs to another user of this computer, or it is locked\. The folder is still linked/);
  assert.match(flat(r), /^ playground is not linked, so there is nothing to take out\./, "phd reads no link file that is a link itself");
  assert.match(r.stdout, /✓ website +unlinked, and My product website #proj4 is not in the group My product any more\n/);
  assert.match(r.stderr, /1 of 2 folders is done\n +fix: run phd unlink again\. It goes on from here, and what is done stays as it is\n/);
  assert.doesNotMatch(r.stdout + r.stderr, /EACCES|node:fs/);
  const after = photo(top);
  for (const name of ["old website", "playground"]) assert.deepEqual(below(after, name), below(shape, name), `${name} is untouched`);
  assert.ok(named("My product old website").groupId && named("My product playground").groupId, "and so is its project");
  assert.equal(fake.bin.length, 0);
});

test("a bench and its apps: an app is sent to its bench, one with a project of its own hears the way back that works there, and the passwords stay out of Git", async () => {
  const { fake, phd, env, named, at } = await computer(), bench = at("shop-bench"), app = path.join(bench, "apps", "hr_tools"), site = "sites/shop.test/site_config.json";
  writeTree(bench, { "Procfile": "web: bench serve\n", "sites/apps.txt": "frappe\nhr_tools\n", [site]: '{"db_password":"made-up"}', "config/redis.conf": "", "env/lib/x.py": "" });
  for (const [name, org] of [["frappe", "frappe"], ["hr_tools", "demo-work"]]) git(makeRepo(path.join(bench, "apps", name), env, { [`${name}/hooks.py`]: "", [`${name}/__init__.py`]: "" }), env, "remote", "add", "origin", `https://github.com/${org}/${name}.git`);
  assert.equal((await phd(bench, "link", "--all", "--yes")).code, 0);
  let r = await phd(app, "unlink", "--yes", "--here");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /hr_tools has no link of its own\. It is in the bench \S+shop-bench, which is linked\. Nothing was changed\n +fix: to unlink that one, run phd unlink there/);

  assert.equal((await phd(app, "link", "--create", "Hr tools")).code, 0);
  const alone = named("Hr tools");
  r = await phd(app, "unlink", "--yes", "--bin");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  // phd link --all in the bench has no number for an app
  assert.match(r.stdout, new RegExp(`\\n {4}The wrong one\\? {3}open Bin in the dashboard and press Restore\\n {21}then run phd link --project ${alone.ref} in the folder\\n`));
  fake.projects.push(...fake.bin.splice(0));
  assert.equal((await phd(app, "link", "--project", alone.ref)).code, 0, "and that is so");

  r = await phd(bench, "unlink", "--yes", "--bin");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual([fake.bin.map((p) => p.name), existsSync(path.join(bench, ".phd.json")), existsSync(path.join(app, ".phd.json")), readFileSync(path.join(bench, site), "utf8")], [["shop-bench"], false, true, '{"db_password":"made-up"}']);
  assert.doesNotMatch(git(bench, env, "add", "-A", "-n"), /sites|env|config/);
});

test("a file that phd may not change is said before the dashboard hears of anything, also when the link is one itself", { skip: process.getuid?.() === 0 && "root may write everywhere" }, async () => {
  const { fake, phd, top, folder, named, env, places } = await product(), backend = folder("backend"), play = named("My product playground");
  renameSync(path.join(backend, ".phd.json"), path.join(backend, "settings.json"));
  symlinkSync("settings.json", path.join(backend, ".phd.json"));
  git(backend, env, "add", "-A");      // phd reads a link that Git knows
  chmodSync(path.join(folder("old website"), ".phd"), 0o555);
  const own = path.join(folder("website"), ".phd.json");      // with a key of the person it is written, not deleted
  writeFileSync(own, JSON.stringify({ ...JSON.parse(readFileSync(own, "utf8")), colour: "green" }));
  chmodSync(own, 0o444);
  const before = photo(top), there = { ...places() };
  const r = await phd(top, "unlink", "backend", "old website", "playground", "website", "--yes", "--bin");
  const now = await phd(backend, "link", "--unlink");
  const after = photo(top);
  chmodSync(path.join(folder("old website"), ".phd"), 0o755);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(flat(r), /✗ backend The \.phd\.json of this folder is a symbolic link, and phd changes nothing through one\. Put the file itself in its place\. The folder is still linked/);
  assert.match(flat(r), /✗ old website phd may not change \.phd in this folder\. It belongs to another user of this computer, or it is locked\. The folder is still linked/);
  assert.match(flat(r), /✗ website phd may not change \.phd\.json in this folder\./);
  assert.match(flat(r), /✓ playground unlinked/);
  assert.deepEqual([now.code, /✓/.test(now.stdout)], [1, false], now.stdout);
  assert.match(now.stderr, /The \.phd\.json of this folder is a symbolic link/);
  assert.deepEqual(fake.bin.map((p) => p.id), [play.id], "no other project left the dashboard");
  delete there[play.id];
  assert.deepEqual(places(), there, "and no other folder left Devices");
  for (const name of ["backend", "old website", "website"]) assert.deepEqual(below(after, name), below(before, name), `${name} is untouched`);
});

test("what belongs to the person stays, byte for byte", async () => {
  const { phd, top, folder, env } = await product(), dir = folder("website"), outside = path.join(top, "..", "outside");
  const own = {
    "CLAUDE.md": "# Website\n\nTwo spaces at the end  \n", "AGENTS.md": "# Agents\n", ".gitignore": "node_modules\n", ".ignore": "!dist\n",
    ".phd/notes.txt": "mine\n", "phd documentation/user documentation/screen shots/start.txt": "a picture\n",
  };
  const block = readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
  writeTree(dir, { ...own, "CLAUDE.md": own["CLAUDE.md"] + block });
  const link = JSON.parse(readFileSync(path.join(dir, ".phd.json"), "utf8"));
  writeFileSync(path.join(dir, ".phd.json"), JSON.stringify({ ...link, colour: "green" }));
  // a folder of phd that is a link to somewhere else: nothing behind it is touched
  mkdirSync(outside, { recursive: true });
  const docs = path.join(dir, "phd documentation", "dev documentation");
  rmSync(docs, { recursive: true });
  symlinkSync(outside, docs);
  git(dir, env, "add", "-A");
  git(dir, env, "commit", "-q", "-m", "linked");
  const head = git(dir, env, "rev-parse", "HEAD"), plan = await phd(dir, "unlink", "--check", "--keep");
  assert.equal(plan.code, 0, plan.stderr);
  assert.match(flat(plan), /phd removes what it made in this folder: the project in \.phd\.json, \.phd\/SOP\.md and the lines of phd in CLAUDE\.md\. Your files stay as they are\./);
  assert.match(flat(plan), /\.phd\.json is in the Git repository of this folder\. Until you commit that it is gone, the link comes back with the next checkout\./);
  const r = await phd(dir, "unlink", "--yes", "--keep");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  for (const [file, text] of Object.entries(own)) assert.equal(readFileSync(path.join(dir, file), "utf8"), text, file);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, ".phd.json"), "utf8")), { colour: "green" });
  assert.ok(lstatSync(docs).isSymbolicLink() && existsSync(outside));
  assert.equal(git(dir, env, "rev-parse", "HEAD"), head, "no commit of its own");
  assert.ok(!existsSync(path.join(dir, ".phd/SOP.md")));
  assert.match(r.stdout, /Next\n +Commit +that \.phd\.json is gone, in this folder\n/);
});

test("phd link --unlink lets go of the folder at once, and leaves nothing behind either", async () => {
  const { fake, phd, top, folder, before, named, places, env } = await product(), old = named("My product old website"), group = old.groupId;
  const r = await phd(folder("old website"), "link", "--unlink");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ Unlinked \S.*old website\. Your files stay as they are\. phd took out \.phd\.json, \.phd\/SOP\.md, CLAUDE\.md and the empty folders of phd documentation\n +Its project stays in the dashboard as it is\n$/);
  assert.deepEqual(below(files(top), "old website"), below(before, "old website"));
  assert.deepEqual([old.groupId, fake.bin.length, places()[old.id]], [group, 0, undefined]);

  // without the dashboard the folder is free all the same, as before, and the person hears what is still to be seen there
  const { folder: at, named: by, phd: run } = await product(), web = by("My product website");
  const away = await runCli(["link", "--unlink"], { env: { ...env, PHD_URL: "http://127.0.0.1:9" }, cwd: folder("website") });
  assert.equal(away.code, 0, away.stderr);
  assert.ok(web && !existsSync(path.join(folder("website"), ".phd.json")));

  // a second working copy came with the link of its repository. The place in Devices stays with that one
  const main = at("backend"), copy = path.join(path.dirname(at(".")), "copy");
  git(main, env, "add", "-A"); git(main, env, "commit", "-q", "-m", "linked"); git(main, env, "worktree", "add", "-q", copy);
  const no = await run(copy, "unlink", "--yes", "--here");
  assert.equal(no.code, 1);
  assert.match(no.stderr, /This folder is a second working copy \(git worktree\) of .*backend, and has its link from there\. Nothing was changed\n +fix: run phd unlink in that folder/);
  assert.equal((await run(copy, "link", "--unlink")).code, 0);
  assert.ok(existsSync(path.join(main, ".phd.json")) && !existsSync(path.join(copy, ".phd.json")));
});

test("a project that is not in the dashboard any more: status, doctor and phd link --all name the way out, and it finishes the job", async () => {
  const { fake, phd, talk, top, folder, before, state } = await product(), at = fake.projects.findIndex((p) => p.name === "My product old website");
  fake.projects.splice(at, 1);
  fake.accounts = {};      // a dashboard that answers which account a project has, and so knows that this one is gone
  for (const words of [["status"], ["doctor"]]) assert.match((await phd(folder("old website"), ...words)).stdout, /the project of this folder is not in the dashboard any more[\s\S]*take it back from the Bin there\.[^\n]*If the link was a mistake: phd unlink/);
  assert.match((await phd(top, "link", "--all", "--check")).stdout, /old website: take its project back from the Bin in the dashboard\. For a new one, [^\n]*\. If the link was a mistake, run phd unlink "old website" here\./);
  fake.requests.length = 0;
  const r = await talk(top, ["y"], "old website");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^\n {2}old website is linked to a project that is not in the dashboard any more\.\n/);
  assert.match(r.stdout, /\n +2 +old website +its project is not in the dashboard any more\n/);
  assert.match(r.stdout, /✓ old website +unlinked\n/);
  assert.deepEqual(below(files(top), "old website"), below(before, "old website"));
  assert.equal(state().links[folder("old website")], undefined);
  assert.deepEqual(writes(fake), ["POST /api/agent/link"]);
});

const TODAY = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

test("a folder that was taken out stays out, until its number is typed in phd link --all", async () => {
  const { fake, phd, talk, top, folder, named, box, env } = await product(), web = named("My product website"), out = new RegExp(`\\n +4 +website +left out: you took it out on ${TODAY} +github\\.com/demo-shop/website\\n`);
  assert.equal((await phd(folder("website"), "unlink", "--yes", "--keep")).code, 0);      // in the folder itself, and the folder of the product knows it
  fake.requests.length = 0;
  const look = await phd(top, "link", "--all", "--check");
  assert.match(look.stdout, out);
  assert.match(look.stdout, /\n {2}website: to link it again, type its number in phd link --all\.\n[\s\S]*Everything else is linked already\. Nothing was changed\./);
  for (let i = 0; i < 2; i++) assert.match((await phd(top, "link", "--all", "--yes")).stdout, out, `run ${i + 1}: it is not forgotten`);
  for (const [cwd, ...words] of [[top, "status"], [top, "doctor"], [folder("website"), "status"]]) assert.doesNotMatch((await phd(cwd, ...words)).stdout, /website is new|is not linked on this computer yet/, words.join());
  const start = await runCli(["hook", "SessionStart"], { env, cwd: top, input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "s_unlink_0001", cwd: top, source: "startup" }) });
  assert.doesNotMatch(start.stdout, /website is new/);
  assert.deepEqual([web.groupId, existsSync(path.join(folder("website"), ".phd.json"))], [null, false]);

  // Return leaves it, its number takes it back: the same project, connected again
  const link = (...answers) => talkToCli(["link", "--all"], { env, cwd: top, answers });
  let r = await link("");
  assert.deepEqual([r.code, r.unasked], [0, 0]);
  assert.match(r.stdout, /\n {2}website: to link it again, type its number\.\n[\s\S]*A number, or Return to change nothing: [\s\S]*Nothing was changed\.\n\n$/);
  assert.match((await phd(top, "link", "--all", "--check")).stdout, out);
  r = await link("9", "4", "y");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), /9 .*Type one of the numbers in the list, or press Return\..* 4 website goes to My product website #proj4, by its Git address .*✓ website My product website #proj4 .*Connected as My product/);
  assert.equal(web.groupId, named("My product").groupId);
  assert.equal(fake.projects.length, 5, "no second project");
  assert.match((await phd(top, "link", "--all", "--check")).stdout, /Everything is linked already\. Nothing was changed\./);
  assert.ok(box);
});

test("the wrong one was taken out: before a second project is made, the list says that the first one may be in the Bin", async () => {
  const { fake, talk, top, folder, named, env } = await product(), old = named("My product old website"), hint = /old website: is its earlier project in the Bin\? Then answer n, open Bin in the dashboard and press Restore\. After that, run phd link --all again\./;
  const out = await talk(top, ["2", "1", "y"]);
  assert.equal(out.code, 0);
  assert.match(out.stdout, /\n {4}The wrong one\? {3}open Bin in the dashboard and press Restore\n {21}then run phd link --all here and type its number\n/, "a line for each step, so no command is broken in a window of 80 letters");
  const link = (...answers) => talkToCli(["link", "--all"], { env, cwd: top, answers });
  let r = await link("2", "n");
  assert.deepEqual([r.code, r.unasked], [0, 0], r.stdout + r.stderr);
  const [first, second] = flat(r).split("A number, or Return to change nothing:");
  assert.doesNotMatch(first, hint, "its number was not typed yet");
  assert.match(second, /2 old website a new project "My product old website"/);
  assert.match(second, hint);
  assert.match(second, /Go on\? y for yes, n for no, or a number to change one: n Nothing was changed\./);
  // restored, its number takes the same project back, and nothing is said of the Bin
  fake.projects.push(...fake.bin.splice(0));
  r = await link("2", "y");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), /2 old website goes to My product old website #proj2, by its Git address/);
  assert.doesNotMatch(flat(r), hint);
  assert.deepEqual([JSON.parse(readFileSync(path.join(folder("old website"), ".phd.json"), "utf8")).project, fake.projects.length], [old.id, 5], "the same project, and no second one");
});

test("a project that somebody disconnected in the dashboard stays by itself, and this computer connects it again only when its number is typed", async () => {
  const { fake, phd, top, named, env } = await product(), web = named("My product website"), group = web.groupId, apart = /website +is linked to My product website #proj4\. Somebody disconnected it in the dashboard, and it stays so /;
  web.groupId = null;
  fake.requests.length = 0;
  for (const words of ["--check", "--yes", "--yes"]) {
    const r = await phd(top, "link", "--all", words);
    assert.match(flat(r), apart, words);
    assert.match(r.stdout, /\n {2}website: to connect it again, type its number in phd link --all\.\n/);
    assert.doesNotMatch(r.stdout, /joins? the group/);
  }
  assert.deepEqual([web.groupId, writes(fake)], [null, []]);
  const r = await talkToCli(["link", "--all"], { env, cwd: top, answers: ["4", "y"] });
  assert.match(r.stdout, /website joins the group My product, so Claude knows that they belong together\.[\s\S]*✓ Connected as My product/);
  assert.equal(web.groupId, group);

  // a computer that never ran it knows nothing of that, and says what it is about to do
  web.groupId = null;
  updateState((s) => { delete s.links[top].connected; }, env);
  assert.match((await phd(top, "link", "--all", "--check")).stdout, /website joins the group My product/);
});

test("the folder of the product alone, and then everything", async () => {
  const { fake, phd, talk, top, before, named, state, places } = await product(), group = named("My product").groupId;
  const r = await talk(top, ["0", "2", "y"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), / 0 This folder My product #proj5 leaves the group My product, for everybody, and stays in Projects .*backend, old website, playground and website stay linked and connected\./);
  assert.ok(!existsSync(path.join(top, ".phd.json")) && existsSync(path.join(top, ".git")) && existsSync(path.join(top, ".gitignore")), "the repository that phd made stays");
  assert.deepEqual(fake.projects.filter((p) => p.groupId === group).length, 4);
  assert.match((await phd(top, "link", "--all", "--check")).stdout, new RegExp(`\\n +0 +This folder +left out: you took it out on ${TODAY}\\n`));

  // the services alone still make a list
  assert.match((await phd(top, "unlink", "--check")).stdout, /My product has 4 linked folders\n/);
  const all = await phd(top, "unlink", "--all", "--yes", "--bin");
  assert.equal(all.code, 0, all.stdout + all.stderr);
  assert.deepEqual([fake.bin.length, fake.projects.map((p) => p.name), Object.keys(places())], [4, ["My product"], []]);
  for (const name of ["backend", "old website", "playground", "website"]) assert.deepEqual(below(files(top), name), below(before, name), name);
  assert.deepEqual(Object.values(state().links).filter((l) => l.projectId), []);
  const none = await phd(top, "unlink");
  assert.deepEqual([none.code, /My product is not linked, so there is nothing to take out\n +fix: run phd unlink in the folder that was linked/.test(none.stderr)], [1, true], none.stderr);

  // who links a product again after all of it was taken out begins anew
  const again = await phd(top, "link", "--all", "--check");
  assert.doesNotMatch(again.stdout, /you took it out/);
  assert.match(again.stdout, /backend +a new project "My product backend"/);
});

test("a worker of the last session that comes too late puts nothing back", async () => {
  const { fake, phd, top, folder, before, places, env, state } = await product(), dir = folder("old website"), { id } = fake.projects.find((p) => p.name === "My product old website");
  const job = { kind: "stop", root: dir, cwd: dir, projectId: id, sessionId: "s_unlink_0002", transcript: path.join(dir, "none.jsonl") }, cfg = { url: fake.url, deviceId: [...fake.devices.keys()][0] };
  assert.equal((await phd(dir, "unlink", "--yes", "--here")).code, 0);
  fake.requests.length = 0;
  fake.docs = new Map([["d1", { id: "d1", path: "dev documentation/plan.md", hash: createHash("sha256").update("# Plan\n").digest("hex"), updatedAt: "2026-12-28T00:00:00.000Z", data: Buffer.from("# Plan\n") }]]);
  await runWorker({ ...process.env, ...env, PHD_HOOK_PAYLOAD: JSON.stringify(job) });
  await syncDocs({ api: createApi({ url: fake.url, token: TEST_TOKEN }), cfg, env, root: dir, projectId: id, auto: true });      // it waited for the lock while the folder was cleared
  assert.deepEqual([writes(fake), places()[id], state().links[dir]], [[], undefined, undefined]);
  assert.deepEqual(below(files(top), "old website"), below(before, "old website"));
});
