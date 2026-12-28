/**
 * Work in a second working copy of a repository (`git worktree`) reaches the dashboard after the merge, and not before (#card1674):
 * the real program, as Claude Code runs it, in a repository, a bench and a folder with several services.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { receiveAll } from "../lib/commands/docs.mjs";
import { isWorktreeOf, ownFolder } from "../lib/git.mjs";
import { appOf, scanBench } from "../lib/index/frappe.mjs";
import { rememberLink } from "../lib/project.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, until, writeTree } from "./helpers/fixtures.mjs";
import { writeTranscript } from "./helpers/transcripts.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });

const OLDER = /The steps above count: \.phd\/SOP\.md in this folder is not up to date/;
const NOTE = /second working copy \(git worktree\) of (.+): pages written here reach the dashboard after the merge/;

/** A computer that is signed in, with a dashboard of its own. */
async function computer(projects = []) {
  const fake = await startFakeDashboard({ projects });
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), env = box.env;
  const phd = async (cwd, ...args) => { const r = await runCli(args, { env, cwd }); return r.code === 0 ? r.stdout : assert.fail(r.stdout + r.stderr); };
  const commit = (dir, words = "work") => { git(dir, env, "add", "-A"); git(dir, env, "commit", "-q", "--allow-empty", "-m", words); };
  const ids = {};      // each folder has a session of its own
  const pc = {
    fake, box, env, phd, commit,
    /** The file that says to which project a folder belongs. */
    linkFile: (project) => JSON.stringify({ project, url: fake.url }),
    /** A repository that a person linked, with all that `phd` wrote committed. */
    async linked(rel, files) {
      const dir = makeRepo(path.join(box.root, rel), env, files);
      await phd(dir, "link", "--create", path.basename(rel));
      commit(dir, "link");
      return dir;
    },
    /** A second working copy where Claude Code makes them, or at `at`. */
    worktree(own, branch, at = path.join(own, ".claude/worktrees", branch)) { git(own, env, "worktree", "add", "-q", "-b", branch, at); return at; },
    /** One event of a session of Claude in `cwd` that was started in `from`, with the end of the work it leaves behind. → what Claude reads, and what that work was */
    async claude(event, cwd, more = {}, from = cwd) {
      // a minute passes between two states of Git
      updateState((s) => { delete s.lastWorker; for (const p of Object.values(s.projects)) delete p.gitAt; }, env);
      const sessionId = ids[cwd] ??= randomUUID(), { file } = writeTranscript(box.claudeDir, { cwd, sessionId, count: 4 });
      const r = await runCli(["hook", event], { env: { ...env, CLAUDE_PROJECT_DIR: from }, cwd, input: JSON.stringify({ session_id: sessionId, transcript_path: file, cwd, hook_event_name: event, ...more }) });
      assert.deepEqual([r.code, r.stderr], [0, ""]);
      const did = event === "UserPromptSubmit" ? null : (await until(() => readState(env).lastWorker))?.did;
      return { says: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput?.additionalContext ?? "" : "", did };
    },
    device: () => [...fake.devices.values()][0],
    session: (cwd) => fake.sessions.get(ids[cwd]),
    pages: () => [...fake.docs.keys()].sort(),
    /** The folders whose state of Git went up. */
    reported: (id) => (fake.git.get(id) ?? []).flatMap((b) => b.repos.map((r) => r.root)),
    project: (name) => fake.projects.find((p) => p.name === name),
  };
  return pc;
}
const rulesIn = (dir) => readFileSync(path.join(dir, ".phd/SOP.md"), "utf8");
const page = (dir, name, text) => writeTree(dir, { [`phd documentation/dev documentation/${name}`]: text });

test("a page written in a worktree reaches the dashboard with the first answer in the repository's own folder after the merge", async () => {
  const pc = await computer(), own = await pc.linked("shop", { "README.md": "# shop\n", "src/index.js": "export const a = 1;\n" }), { id } = pc.project("shop"), { fake } = pc;
  const tree = pc.worktree(own, "fix");
  fake.git.clear();

  const start = await pc.claude("SessionStart", tree, { source: "startup" });
  assert.match(start.says, /standing brief \(start\)[\s\S]*1\. Read the card before you start\./, "the brief comes as before");
  assert.equal(NOTE.exec(start.says)?.[1], own, "and Claude is told once");
  assert.ok(existsSync(path.join(tree, ".phd/SOP.md")));
  page(tree, "Checkout.md", "# Checkout\n\nWritten in the worktree.\n");
  const prompt = await pc.claude("UserPromptSubmit", tree, { prompt: "describe the checkout" });
  assert.match(prompt.says, /standing SOP/);
  assert.doesNotMatch(prompt.says, NOTE);
  await pc.claude("Stop", tree);
  await pc.claude("SessionEnd", tree);

  assert.equal(pc.device().paths[id], own, "Devices names the repository's own folder");
  assert.deepEqual(pc.pages(), [], "nobody merged the page");
  assert.deepEqual(pc.reported(id), [], "nor the branch");
  const { projectId, status, cwd } = pc.session(tree);
  assert.deepEqual([projectId, status, cwd], [id, "ended", tree], "the conversation is stored with the project");
  assert.deepEqual(fake.prompts.map((p) => p.prompt), ["describe the checkout"]);

  // work in the own folder goes on meanwhile. Before, it downloaded the page there, and the merge stopped at it
  await pc.claude("SessionStart", own, { source: "startup" });
  pc.commit(tree, "a page");
  git(own, pc.env, "merge", "-q", "fix");
  const answer = await pc.claude("Stop", own);
  assert.deepEqual(pc.pages(), ["dev documentation/Checkout.md"]);
  assert.deepEqual(pc.reported(id), [own]);
  assert.ok(answer.did.includes("git:1"), String(answer.did));
  assert.doesNotMatch((await pc.claude("SessionStart", own, { source: "resume" })).says, NOTE);
});

test("a session that goes into a worktree later still speaks for the folder it was started in, and hears where its pages go", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix"), { id } = pc.project("shop");
  pc.fake.git.clear();
  page(tree, "Checkout.md", "# Checkout\n");
  assert.match((await pc.claude("SessionStart", tree, { source: "compact" }, own)).says, NOTE);
  await pc.claude("Stop", tree, {}, own);
  assert.deepEqual([pc.device().paths[id], pc.pages(), pc.reported(id)], [own, [], [own]]);
});

test("a slow Git costs a session in a worktree that sentence, and never the brief", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix"), { id } = pc.project("shop");
  const bin = path.join(pc.box.root, "slow"), real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);
  // as on a computer that is busy, or a folder on a network disk. The work that the hook leaves behind has time
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\n[ -n "$PHD_HOOK_PAYLOAD" ] || case "$*" in *git-common-dir*) sleep 2;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  Object.assign(pc.env, { PATH: `${bin}${path.delimiter}${pc.env.PATH}`, PHD_HOOK_BUDGET_MS: "1500" });
  pc.fake.sop.push("Show the person a picture.");
  const { says } = await pc.claude("SessionStart", tree, { source: "startup" });
  assert.match(says, /standing brief \(start\)/);
  assert.doesNotMatch(says, NOTE);
  assert.match(says, OLDER, "to compare the two texts, nobody waits for Git (#card1717)");
  assert.doesNotMatch(rulesIn(tree), /picture/, "nobody knows whether this is a worktree, so phd writes nothing in it (#card1717)");
  assert.deepEqual([pc.device().paths[id], Object.keys(readState(pc.env).links)], [own, [own]], "nobody took the worktree for a folder of the project");
});

test("a rule that changes while a branch is open does not stop the merge, and Claude hears in the worktree which rules count (#card1717)", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix"), { env, fake } = pc, before = rulesIn(tree);
  assert.doesNotMatch((await pc.claude("SessionStart", tree, { source: "startup" })).says, OLDER);
  fake.sop.push("Show the person a picture.");
  assert.match((await pc.claude("SessionStart", tree, { source: "startup" })).says, new RegExp(`4\\. Show the person a picture\\.[\\s\\S]*${OLDER.source}`));
  assert.equal(rulesIn(tree), before, "the branch brings the file, and phd leaves it alone");
  assert.doesNotMatch((await pc.claude("SessionStart", own, { source: "startup" })).says, OLDER);
  assert.match(rulesIn(own), /4\. Show the person a picture\./);
  page(tree, "Checkout.md", "# Checkout\n");
  pc.commit(tree, "everything that is there");
  git(own, env, "merge", "-q", "fix");
  assert.match(rulesIn(own), /4\. Show the person a picture\./);

  // without the dashboard, the rules are those of the repository's own folder
  fake.failNext.push({ match: /briefing/, status: 503, times: 9 });
  assert.ok((await pc.claude("SessionStart", tree, { source: "startup" })).says.includes(`The project's rules are in ${own}/.phd/SOP.md.`));
});

test("a branch that brings a .phd/SOP.md of its own still stops at the one phd wrote, and the way out on the help page works (#card1717)", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix", path.join(pc.box.root, "fix")), { env, fake } = pc;
  fake.sop.push("Show the person a picture.");
  await pc.claude("SessionStart", own, { source: "startup" });
  writeFileSync(path.join(tree, ".phd/SOP.md"), `${rulesIn(tree)}As phd up to 0.3.7 left it in a branch, or as a colleague committed it.\n`);
  pc.commit(tree);
  assert.throws(() => git(own, env, "merge", "-q", "fix"), /SOP\.md/);
  git(own, env, "checkout", "--", ".phd/SOP.md");
  git(own, env, "merge", "-q", "fix");
  // >>> phd does not write it again before a rule changes: a file that nobody changed would be in the way of the next git switch or merge
  assert.match((await pc.claude("SessionStart", own, { source: "startup" })).says, OLDER);
  assert.equal(git(own, env, "status", "--porcelain"), "");
  fake.sop.pop();
  assert.doesNotMatch((await pc.claude("SessionStart", own, { source: "startup" })).says, OLDER);
  assert.doesNotMatch(rulesIn(own), /colleague/);
});

test("phd doctor in a worktree without .phd/SOP.md does not send the person to phd link, which would make the worktree the folder of the project (#card1717)", async () => {
  const pc = await computer(), own = await pc.linked("shop");
  git(own, pc.env, "rm", "-q", "--cached", ".phd/SOP.md");
  git(own, pc.env, "commit", "-q", "-m", "without the rules");
  const tree = pc.worktree(own, "fix"), doctor = async (cwd) => (await runCli(["doctor"], { env: pc.env, cwd })).stdout;
  await pc.claude("SessionStart", tree, { source: "startup" });
  assert.ok(!existsSync(path.join(tree, ".phd/SOP.md")));
  assert.doesNotMatch(await doctor(tree), /SOP\.md is missing|rewrites it/);
  rmSync(path.join(own, ".phd/SOP.md"));
  assert.match(await doctor(own), /SOP\.md is missing[\s\S]*phd link/);
});

test("a page that is new in the dashboard comes to the repository's own folder, and into no worktree", async () => {
  const pc = await computer(), own = await pc.linked("shop"), other = await pc.linked("other"), tree = pc.worktree(own, "fix");
  page(other, "News.md", "# News\n");      // the made-up dashboard has one list of pages for all projects
  await pc.claude("Stop", other);
  for (const event of ["SessionStart", "Stop", "SessionEnd"]) await pc.claude(event, tree, { source: "startup" });
  assert.equal(git(tree, pc.env, "status", "--porcelain"), "", "nothing changed there that its session did not change");
  await pc.claude("SessionStart", own, { source: "startup" });
  assert.equal(readFileSync(path.join(own, "phd documentation/dev documentation/News.md"), "utf8"), "# News\n");
});

test("a copy of the project on a new computer: Devices hears of the repository's own folder, also when Claude starts in a worktree first", async () => {
  const pc = await computer([{ id: "p_shop", ref: "proj1", name: "Shop" }]);
  // the branch that is checked out there can be older than its `.phd.json`: then nothing says that this folder is the project's
  const own = makeRepo(path.join(pc.box.root, "shop"), pc.env, { "README.md": "# Shop\n", ".phd.json": pc.linkFile("p_shop") }), tree = pc.worktree(own, "fix");
  assert.deepEqual((await pc.claude("SessionStart", tree, { source: "startup" })).did.slice(0, 2), ["device", "link"]);
  assert.equal(pc.device().paths.p_shop, own);
  assert.deepEqual(Object.keys(readState(pc.env).links), [own], "a worktree comes and goes, so this computer does not keep it as one more folder of the project");
  assert.ok(!(await pc.claude("SessionStart", tree, { source: "startup" })).did.includes("link"), "once");
  // the way to a folder can go over a symbolic link: that is no second folder of the project
  updateState((s) => { s.links = { [path.join(pc.box.root, "way")]: s.links[own] }; }, pc.env);
  symlinkSync(own, path.join(pc.box.root, "way"));
  assert.ok(!(await pc.claude("SessionStart", tree, { source: "startup" })).did.includes("link"));
});

test("what phd up to 0.3.7 did with a worktree is put right: the place goes back with the next session in the repository's own folder", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix"), { id } = pc.project("shop");
  pc.device().paths[id] = tree;
  rememberLink(pc.env, { root: tree, projectId: id, url: pc.fake.url });
  updateState((s) => { s.links[tree].posted = true; }, pc.env);
  page(tree, "Checkout.md", "# Checkout\n");
  await pc.claude("Stop", tree);
  assert.deepEqual(pc.pages(), []);
  assert.deepEqual(Object.keys(readState(pc.env).links), [own]);
  await pc.claude("SessionStart", own, { source: "startup" });
  assert.equal(pc.device().paths[id], own);
});

test("background sync brings no page into a worktree that phd up to 0.3.7 noted as a folder of the project, and does not ask for it (#card1717)", async () => {
  for (const noted of ["own tree", "tree own", "tree"]) {
    const pc = await computer(), own = await pc.linked("shop"), other = await pc.linked("other"), tree = pc.worktree(own, "fix"), { id } = pc.project("shop");
    page(other, "News.md", "# News\n");      // the made-up dashboard has one list of pages for all projects
    await pc.phd(other, "docs", "sync");
    pc.device().paths[id] = tree;
    updateState((s) => { s.links = Object.fromEntries(noted.split(" ").map((k) => [{ own, tree }[k], { projectId: id, url: pc.fake.url, posted: true }])); }, pc.env);
    const minute = async () => { pc.fake.reset(); await receiveAll({ env: pc.env, cwd: own }); return pc.fake.requests.length; };
    await minute();
    assert.equal(git(tree, pc.env, "status", "--porcelain"), "", noted);
    assert.deepEqual(Object.keys(readState(pc.env).links), noted === "tree" ? [] : [own], noted);
    // where only the worktree was noted, the next session names the repository's own folder
    if (noted === "tree") { assert.equal(await minute(), 0); await pc.claude("SessionStart", tree, { source: "startup" }); await minute(); }
    assert.equal(await minute(), 2, `${noted}: what changed is asked, and the report is sent, for one folder`);
    assert.equal(pc.device().paths[id], own, noted);
    assert.ok(existsSync(path.join(own, "phd documentation/dev documentation/News.md")), noted);
  }
  // a person who ran phd link in the worktree gets the pages there
  const pc = await computer(), own = await pc.linked("shop"), other = await pc.linked("other"), tree = pc.worktree(own, "next", path.join(pc.box.root, "next"));
  await pc.phd(tree, "link");
  page(other, "News.md", "# News\n");
  await pc.phd(other, "docs", "sync");
  await receiveAll({ env: pc.env, cwd: tree });
  assert.ok(existsSync(path.join(tree, "phd documentation/dev documentation/News.md")));
});

test("the code index that phd up to 0.3.7 sent from a worktree is replaced, although no session runs in that worktree again", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix", path.join(pc.box.root, "fix")), { id } = pc.project("shop");
  await pc.phd(tree, "link");
  await pc.phd(tree, "index");
  assert.equal(pc.fake.index.get(id).root, tree);
  updateState((s) => { delete s.links[tree].byHand; s.links[own].posted = true; delete s.projects[id].told; }, pc.env);      // as it was left: both are folders of the project, and nothing says which one spoke
  await pc.claude("SessionStart", own, { source: "startup" });
  assert.equal(pc.fake.index.get(id).root, own);
});

test("a worktree in which a person ran phd link speaks for the project, until phd link in another folder", async () => {
  const pc = await computer(), own = await pc.linked("shop"), { id } = pc.project("shop"), tree = pc.worktree(own, "next", path.join(pc.box.root, "shop next"));
  await pc.phd(tree, "link");
  pc.fake.git.clear();
  page(tree, "Checkout.md", "# Checkout\n");
  assert.doesNotMatch((await pc.claude("SessionStart", tree, { source: "startup" })).says, NOTE);
  await pc.claude("Stop", tree);
  assert.deepEqual([pc.device().paths[id], pc.pages(), pc.reported(id)], [tree, ["dev documentation/Checkout.md"], [tree]]);

  // over a symbolic link it is the same folder
  symlinkSync(pc.box.root, path.join(pc.box.root, "way"));
  page(tree, "Cart.md", "# Cart\n");
  await pc.claude("Stop", path.join(pc.box.root, "way", "shop next"));
  assert.deepEqual(pc.pages(), ["dev documentation/Cart.md", "dev documentation/Checkout.md"]);

  await pc.phd(own, "link");
  pc.fake.git.clear();
  page(tree, "Payment.md", "# Payment\n");
  assert.match((await pc.claude("SessionStart", tree, { source: "startup" })).says, NOTE);
  await pc.claude("Stop", tree);
  assert.deepEqual([pc.device().paths[id], pc.pages(), pc.reported(id)], [own, ["dev documentation/Cart.md", "dev documentation/Checkout.md"], []]);
});

test("phd link --unlink in a worktree leaves the place to the repository's own folder, or gives it back", async () => {
  const pc = await computer(), own = await pc.linked("shop"), { id } = pc.project("shop");
  await pc.phd(own, "index");
  for (const [branch, byHand, forgotten] of [["one", false], ["two", true], ["three", true, true]]) {
    const tree = pc.worktree(own, branch, path.join(pc.box.root, branch));
    if (byHand) { await pc.phd(tree, "link"); await pc.phd(tree, "index"); }
    if (forgotten) updateState((s) => { delete s.links[own]; }, pc.env);      // as on a new computer: only Git knows of that folder
    assert.equal(pc.device().paths[id], byHand ? tree : own);
    assert.match(await pc.phd(tree, "link", "--unlink"), new RegExp(`The folder of this project on this computer is ${own}\n`));
    assert.equal(pc.device().paths[id], own, "without a folder the dashboard refuses every page of the project from this computer");
    assert.deepEqual([".phd.json", ".phd/SOP.md"].filter((f) => existsSync(path.join(tree, f))), []);
    await pc.claude("SessionStart", own, { source: "startup" });
    assert.equal(pc.fake.index.get(id).root, own);
  }
});

test("a repository without a folder of its own, and one whose own folder belongs to no project: a worktree stands for itself, as before", async () => {
  const pc = await computer([{ id: "p_shop", ref: "proj1", name: "Shop" }]), at = (...rel) => path.join(pc.box.root, ...rel);
  const first = makeRepo(at("first"), pc.env, { "README.md": "# Shop\n", ".phd.json": pc.linkFile("p_shop") });
  git(at(), pc.env, "clone", "-q", "--bare", first, "shop.git");
  git(at("shop.git"), pc.env, "worktree", "add", "-q", at("bare main"), "main");
  const plain = makeRepo(at("plain"), pc.env), tree = pc.worktree(plain, "fix");
  writeFileSync(path.join(tree, ".phd.json"), pc.linkFile("p_shop"));
  for (const dir of [at("bare main"), tree]) {
    pc.fake.docs.clear(); pc.fake.git.clear();
    page(dir, "Checkout.md", `# Checkout\n\n${dir}\n`);
    assert.doesNotMatch((await pc.claude("SessionStart", dir, { source: "startup" })).says, NOTE, dir);
    await pc.claude("Stop", dir);
    assert.deepEqual([pc.device().paths.p_shop, pc.pages(), [...new Set(pc.reported("p_shop"))]], [dir, ["dev documentation/Checkout.md"], [dir]]);
    rmSync(dir, { recursive: true });      // so that the next one gets the place
  }
});

test("without the dashboard, a session in a worktree begins with the copy of the repository's own folder, and phd context show prints it", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix");
  const show = () => runCli(["context", "show"], { env: pc.env, cwd: tree });
  rmSync(path.join(pc.box.configDir, "documentation"), { recursive: true });      // phd link brought one
  assert.match((await show()).stderr, new RegExp(`Run phd context sync in ${own} first`));
  await pc.claude("Stop", own);
  await pc.claude("SessionStart", tree, { source: "startup" });
  pc.fake.failNext.push({ match: /briefing/, status: 503, times: 9 });
  const { says } = await pc.claude("SessionStart", tree, { source: "startup" });
  assert.match(says, /This is the copy on this computer/);
  assert.match(says, NOTE);
  const { code, stdout, stderr } = await show();
  assert.deepEqual([code, JSON.parse(stdout).project.name], [0, "shop"]);
  assert.match(stderr, new RegExp(`phd context sync in ${own}\n`));
});

/** An app of a bench, with a function that other projects can call. */
const app = (dir, env, name, more = {}) => makeRepo(path.join(dir, "apps", name), env, { [`${name}/hooks.py`]: `app_name = "${name}"\n`, [`${name}/__init__.py`]: '__version__ = "1.0.0"\n', [`${name}/api.py`]: "import frappe\n\n@frappe.whitelist()\ndef total():\n    pass\n", ...more });
const NEW_FUNCTION = "import frappe\n\n@frappe.whitelist()\ndef total():\n    pass\n\n@frappe.whitelist()\ndef refund():\n    pass\n";

test("a bench: a worktree of an app tells nothing of the app, and one of the bench nothing of the bench", async () => {
  const pc = await computer([{ id: "p_bench", ref: "proj1", name: "Shop bench", framework: "frappe" }, { id: "p_hr", ref: "proj2", name: "HR tools", framework: "frappe" }]), { env, fake } = pc;
  const bench = makeRepo(path.join(pc.box.root, "shop-bench"), env, { ".gitignore": "/*\n!/.gitignore\n!/.phd.json\n!/phd documentation/\n", ".phd.json": pc.linkFile("p_bench"), "sites/apps.txt": "frappe\nsales_app\nhr_tools\n", "sites/shop.localhost/site_config.json": "{}" });
  // one app is a part of the bench, with the file that phd up to 0.3.6 left in it, and one has a project of its own
  const sales = app(bench, env, "sales_app", { ".phd.json": pc.linkFile("p_bench") }), hr = app(bench, env, "hr_tools", { ".phd.json": pc.linkFile("p_hr") });
  app(bench, env, "frappe");
  for (const dir of [bench, hr]) await pc.claude("Stop", dir);
  const heard = () => ({ places: { ...pc.device().paths }, pages: pc.pages(), git: [pc.reported("p_bench"), pc.reported("p_hr")], lists: fake.appApis.length });
  /** How many functions each project hears that an app offers. */
  const offers = () => Object.fromEntries(fake.appApis.map((a) => [`${a.projectId} ${a.body.data.app}`, a.body.data.functions.length]));
  assert.deepEqual(heard().places, { p_bench: bench, p_hr: hr });
  assert.deepEqual(offers(), { "p_bench sales_app": 1, "p_hr hr_tools": 1 });

  const before = heard(), trees = { sales: pc.worktree(sales, "fix"), hr: pc.worktree(hr, "fix"), bench: pc.worktree(bench, "fix") };
  for (const [name, tree] of Object.entries(trees)) {
    page(tree, `${name}.md`, `# ${name}\n`);
    if (name !== "bench") writeTree(tree, { [`${name === "hr" ? "hr_tools" : "sales_app"}/api.py`]: NEW_FUNCTION });
    const { says } = await pc.claude("SessionStart", tree, { source: "startup" });
    // the pages of an app that is a part of the bench are in the bench: there the sentence would send Claude the wrong way
    assert.equal(NOTE.exec(says)?.[1], { sales: undefined, hr, bench }[name], name);
    await pc.claude("Stop", tree);
    await pc.claude("SessionEnd", tree, { reason: "exit" });
    assert.deepEqual(heard(), before, name);
    assert.equal(pc.session(tree).projectId, name === "hr" ? "p_hr" : "p_bench");
  }
  for (const [name, dir] of [["hr", hr], ["bench", bench]]) { pc.commit(trees[name]); git(dir, env, "merge", "-q", "fix"); await pc.claude("Stop", dir); }
  assert.deepEqual(pc.pages(), ["dev documentation/bench.md", "dev documentation/hr.md"]);
  assert.deepEqual(offers(), { "p_bench sales_app": 1, "p_hr hr_tools": 2 }, "the projects that build on an app hear of a new function after the merge");
});

test("a worktree of an app that lies beside it in apps is not one more app of the bench, and one of a repository elsewhere is (#card1717)", async () => {
  const pc = await computer([{ id: "p_bench", ref: "proj1", name: "Shop bench", framework: "frappe" }]), { env, fake } = pc;
  const bench = makeRepo(path.join(pc.box.root, "shop-bench"), env, { ".gitignore": "/apps/\n", ".phd.json": pc.linkFile("p_bench"), "sites/apps.txt": "frappe\nhr_tools\n" });
  app(bench, env, "frappe");
  const hr = app(bench, env, "hr_tools"), tree = pc.worktree(hr, "fix", path.join(bench, "apps/hr_fix"));
  pc.worktree(hr, "next", path.join(bench, "apps/hr-next"));      // no name for an app, and still a repository
  pc.worktree(app(path.join(pc.box.root, "sources"), env, "sales_app"), "shop", path.join(bench, "apps/sales_app"));
  const told = () => ({
    list: fake.facets.get("p_bench:frappe").data.apps.map((a) => a.name),
    git: fake.git.get("p_bench").at(-1).repos.map((r) => r.app),
    offers: [...new Set(fake.appApis.map((a) => a.body.data.app))],
  });
  const three = { list: ["frappe", "hr_tools", "sales_app"], git: ["frappe", "hr_tools", "sales_app"], offers: ["hr_tools", "sales_app"] };
  await pc.phd(bench, "index");
  await pc.phd(bench, "git");
  assert.deepEqual(told(), three);

  // over a symbolic link, and with the app itself gone: then the worktree is what is left of it
  symlinkSync(pc.box.root, path.join(pc.box.root, "way"));
  await pc.phd(path.join(pc.box.root, "way", "shop-bench"), "git");
  assert.deepEqual(told(), three);
  assert.deepEqual((await scanBench(path.join(pc.box.root, "way", "shop-bench"))).apps.map((a) => a.name), three.list);
  assert.equal(existsSync(tree), true);
});

test("a session in a worktree that lies beside its app in apps works on that app, and hears its rules, its cards and its notes (#card1717)", async () => {
  const pc = await computer([{ id: "p_bench", ref: "proj1", name: "Shop bench", framework: "frappe" }]), { env, fake } = pc;
  const bench = makeRepo(path.join(pc.box.root, "shop-bench"), env, { ".gitignore": "/apps/\n", ".phd.json": pc.linkFile("p_bench"), "sites/apps.txt": "frappe\nhr_tools\n" });
  app(bench, env, "frappe");
  const hr = app(bench, env, "hr_tools"), sales = path.join(bench, "apps/sales_app");
  const trees = { hr_tools: hr, hr_fix: pc.worktree(hr, "fix", path.join(bench, "apps/hr_fix")), sales_app: pc.worktree(app(path.join(pc.box.root, "sources"), env, "sales_app"), "shop", sales) };
  for (const [folder, name] of [["hr_tools", "hr_tools"], ["hr_fix", "hr_tools"], ["sales_app", "sales_app"]]) {
    await pc.claude("SessionStart", path.join(trees[folder], folder === "sales_app" ? folder : "hr_tools"), { source: "startup" }, trees[folder]);
    await pc.claude("UserPromptSubmit", trees[folder], { prompt: "What is open?" });
    assert.deepEqual([fake.calls("/api/agent/briefing").at(-1).query.app, fake.prompts.at(-1).app], [name, name], folder);
  }
  // `bench get-app --soft-link` leaves a link in apps, and the list of the bench passes over it. Its worktree is what the list has then
  const pay = app(path.join(pc.box.root, "sources"), env, "pay_app");
  symlinkSync(pay, path.join(bench, "apps/pay_app"));
  pc.worktree(pay, "fix", path.join(bench, "apps/pay_fix"));
  const listed = (await scanBench(bench)).apps.map((a) => a.name);
  assert.deepEqual(listed, ["frappe", "hr_tools", "pay_fix", "sales_app"]);
  for (const folder of ["frappe", "hr_tools", "hr_fix", "sales_app", "pay_fix"]) assert.ok(listed.includes(await appOf(bench, folder)), `${folder}: the pages show a note for this app`);
});

test("on a computer that never linked the project phd docs sync names the folder where phd link helps, from a worktree and from an app of a bench too (#card1717)", async () => {
  const pc = await computer([{ id: "p_shop", ref: "proj1", name: "Shop" }, { id: "p_bench", ref: "proj2", name: "Shop bench", framework: "frappe" }]), { env, fake } = pc;
  const own = makeRepo(path.join(pc.box.root, "shop"), env, { "README.md": "# Shop\n", ".phd.json": pc.linkFile("p_shop") }), tree = pc.worktree(own, "fix");
  const bench = makeRepo(path.join(pc.box.root, "shop-bench"), env, { ".gitignore": "/apps/\n", ".phd.json": pc.linkFile("p_bench"), "sites/apps.txt": "frappe\nhr_tools\n" }), hr = app(bench, env, "hr_tools");
  const said = async (cwd) => { const r = await runCli(["docs", "sync"], { env, cwd }); assert.equal(r.code, 1, r.stdout); return r.stdout + r.stderr; };
  // the answer of the dashboard while it has no folder of this computer for the project (docs/sync/route.ts there)
  fake.failNext.push({ match: /docs\/sync/, status: 403, times: 99, body: { error: "Link the project on this device." } });
  assert.ok((await said(own)).includes(`the dashboard does not know the folder ${own} for the project — run \`phd link\` in it`));
  assert.ok((await said(hr)).includes(`the dashboard does not know the folder ${bench} for the project — run \`phd link\` in it`), "phd link in the app has nothing to do");
  assert.ok((await said(tree)).includes(`This is a second working copy (git worktree) of ${own}, and the pages of the project come from there.`));
});

test("a folder with several services: a worktree of a service, of a submodule and of the folder itself", async () => {
  const pc = await computer([["p_shop", "Shop"], ["p_site", "Website"], ["p_back", "Backend"]].map(([id, name], i) => ({ id, ref: `proj${i + 1}`, name }))), { env } = pc;
  const files = (project) => ({ "README.md": "# Made up\n", ".phd.json": pc.linkFile(project) });
  const shop = makeRepo(path.join(pc.box.root, "Shop"), env, { ...files("p_shop"), ".gitignore": "/website/\n" });
  const website = makeRepo(path.join(shop, "website"), env, files("p_site"));
  git(shop, env, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", makeRepo(path.join(pc.box.root, "backend"), env, files("p_back")), "backend");
  pc.commit(shop);
  const backend = path.join(shop, "backend");
  for (const [dir, id] of [[shop, "p_shop"], [website, "p_site"], [backend, "p_back"]]) {
    await pc.claude("Stop", dir);
    for (const at of [undefined, path.join(pc.box.root, `${id} fix`)]) {      // where Claude Code makes them, and beside the repository
      const tree = pc.worktree(dir, at ? "beside" : "inside", at), known = pc.pages();
      pc.fake.git.clear();
      page(tree, `${id} ${at ? 2 : 1}.md`, "# Made up\n");
      assert.equal(NOTE.exec((await pc.claude("SessionStart", tree, { source: "startup" })).says)?.[1], dir, tree);
      await pc.claude("Stop", tree);
      assert.deepEqual([pc.device().paths[id], pc.pages(), pc.reported(id)], [dir, known, []], tree);
    }
    pc.commit(path.join(dir, ".claude/worktrees/inside"));
    git(dir, env, "merge", "-q", "inside");
    await pc.claude("Stop", dir);
    assert.ok(pc.pages().includes(`dev documentation/${id} 1.md`), id);
  }
});

test("the code index of the own folder holds nothing of a worktree in it, and an app that is a worktree of a repository elsewhere stays", async () => {
  const pc = await computer([{ id: "p_bench", ref: "proj1", name: "Shop bench", framework: "frappe" }, { id: "p_site", ref: "proj2", name: "Website" }]), { env, fake } = pc;
  const own = await pc.linked("shop", { "src/index.js": "export const a = 1;\n" }), { id } = pc.project("shop");
  pc.worktree(makeRepo(path.join(own, "website"), env, { ".phd.json": pc.linkFile("p_site") }), "wide", path.join(own, "website-wide"));
  const files = async (dir, project) => { await pc.phd(dir, "index"); return fake.index.get(project).index; };
  const before = await files(own, id);
  for (const at of [undefined, path.join(own, "beside")]) writeTree(pc.worktree(own, at ? "beside" : "inside", at), { "server/main.py": "import flask\n", "requirements.txt": "flask==3.0.0\n" });
  const after = await files(own, id);
  assert.deepEqual([after.fileCount, after.techStack, after.libraries], [before.fileCount, before.techStack, before.libraries]);
  assert.doesNotMatch(JSON.stringify(after), /flask|main\.py|worktrees\/inside/);
  assert.deepEqual(readState(env).projects[id].apart.sort(), ["website", "website-wide"], "a service with a project of its own, and its worktree, are counted as before");

  const bench = makeRepo(path.join(pc.box.root, "bench"), env, { ".gitignore": "/apps/\n", ".phd.json": pc.linkFile("p_bench"), "sites/apps.txt": "frappe\nsales_app\n", "sites/shop.localhost/site_config.json": "{}" });
  for (const name of ["frappe", "hr_tools"]) app(bench, env, name);
  pc.worktree(app(path.join(pc.box.root, "sources"), env, "sales_app"), "shop", path.join(bench, "apps/sales_app"));
  pc.worktree(path.join(bench, "apps/sales_app"), "fix", path.join(bench, "apps/sales_app/.claude/worktrees/fix"));
  const tree = JSON.stringify((await files(bench, "p_bench")).dirTree);
  assert.match(tree, /"apps\/sales_app\/sales_app"/);
  assert.doesNotMatch(tree, /worktrees\/fix/);
});

test("phd index in a worktree, typed or asked for by Claude, sends nothing and says where the code index comes from", async () => {
  const pc = await computer(), own = await pc.linked("shop"), tree = pc.worktree(own, "fix"), { id } = pc.project("shop");
  await pc.phd(own, "index");
  const words = `This is a second working copy (git worktree) of ${own}, and the code index of the project comes from there. Merge this branch, then run phd index there.`;
  const typed = await runCli(["index"], { env: pc.env, cwd: tree });
  assert.deepEqual([typed.code, typed.stdout + typed.stderr.replace(/\x1b\[[\d;]*m/g, "")], [1, `\n  ✗ ${words}\n\n`]);
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_index_project", arguments: {} } };
  const asked = await runCli(["mcp"], { env: { ...pc.env, CLAUDE_PROJECT_DIR: tree }, cwd: tree, input: `${JSON.stringify(call)}\n` });
  assert.deepEqual(JSON.parse(asked.stdout).result, { content: [{ type: "text", text: words }], isError: true });
  assert.equal(pc.fake.index.get(id).root, own);
});

test("which folder is the repository's own", async () => {
  const { root, env } = sandbox(), at = (...rel) => path.join(root, ...rel);
  const own = makeRepo(at("own"), env, { "src/a.js": "" });
  git(own, env, "worktree", "add", "-q", "-b", "fix", at("fix"));
  assert.equal(await ownFolder(at("fix", "src")), own);
  assert.deepEqual([await ownFolder(own), await ownFolder(at("own", "src")), await ownFolder(root)], [null, null, null]);
  assert.deepEqual([await isWorktreeOf(at("fix"), own), await isWorktreeOf(own, at("fix")), await isWorktreeOf(own, own)], [true, false, false]);
  // with its Git folder on another disk, a repository has no folder that could be found from there
  git(root, env, "init", "-q", `--separate-git-dir=${at("elsewhere")}`, at("split"));
  assert.equal(await ownFolder(at("split")), null);
  renameSync(own, at("moved"));      // Git does not work in the worktree until `git worktree repair`
  assert.equal(await ownFolder(at("fix")), null);
});
