/**
 * `phd unlink`: what was linked by mistake is taken out again (#card1716).
 *
 * Two things matter most, and have a test for every way that leads there: nothing of the person's own is touched, and no project that holds
 * work goes to the Bin.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { removeEmptyDocs, setupDocs } from "../lib/documentation.mjs";
import { applySop, hasSop, importedIn, removeSop } from "../lib/sop.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, talkToCli, writeTree } from "./helpers/fixtures.mjs";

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
  assert.match(flat(r), /What happens with the 2 projects\? 1 It was a mistake: the projects move to the Bin too\. They stay there for 30 days 2 Keep the projects, and take them out of My product 3 Change nothing in the dashboard\. Only this computer lets go of the folders /);
  assert.match(flat(r), / 2 old website My product old website #proj2 moves to the Bin, for everybody 3 playground My product playground #proj3 moves to the Bin, for everybody /);
  assert.match(flat(r), /From old website and playground go \.phd\.json, \.phd\/SOP\.md, CLAUDE\.md and the empty folders of phd documentation\. phd made them\. Your files stay as they are\./);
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
    [{ notes: 1 }, /holds 1 note\./], [{ steps: 3 }, /holds 3 steps of the SOP that are not standard ones\./], [{ memory: 1 }, /holds 1 entry in Memory\./], [{ roadmap: 2 }, /holds 2 entries in the Roadmap\./], [{ files: 5 }, /holds 5 files\./], [{ texts: 1 }, /holds 1 text such as its description\./],
    [{ sheets: 1 }, /holds 1 thing that phd does not know\./], [{ sheets: ["one"] }, /holds things that phd does not know\./],      // a dashboard that comes later counts more
    [{ pages: 2 }, /holds 2 pages that this folder does not have\./],
    [{ folders: [place] }, /My product old website #proj2 is linked on alex@home-mac too\. It stays\./], [{ folders: [{ path: here }] }, /is linked on another computer too\./],
    [{ conversations: undefined }, /cannot say what is in/], [{ cards: undefined }, /This dashboard cannot say what is in My product old website #proj2\. It stays\./], [{ folders: undefined }, /cannot say what is in/], [{ cards: "3" }, /cannot say what is in/],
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
  assert.match(flat(await talk(folder("website"), [""])), /holds 1 page that this folder does not have\./, "the same page with other words");
  fake.docs = page(createHash("sha256").update("# Plan\n").digest("hex"));
  fake.sessions.set("s_12345678", { projectId: web.id }); fake.sessions.set("s_22345678", { projectId: web.id });
  const r = await talk(folder("website"), ["1", "y"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(flat(r), /moves to the Bin, for everybody, with 2 conversations with Claude and 1 page that this folder has too /);
  assert.deepEqual([fake.bin.map((p) => p.id), readFileSync(path.join(top, file), "utf8")], [[web.id], "# Plan\n"]);
});
