/**
 * A folder on a branch that is older than its `.phd.json` (#card1798). The link belongs to the repository, so what is done there goes where it goes
 * on every other branch, and never to the folder around it. Real repositories and the real program; `onBranches` in lib/git.mjs asks Git.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handleMessage } from "../lib/mcp.mjs";
import { activeLink, knownLinks } from "../lib/project.mjs";
import { expectUpload } from "../lib/sessions.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, sleep, talkToCli, until, writeTree } from "./helpers/fixtures.mjs";
import { writeTranscript } from "./helpers/transcripts.mjs";

const fakes = [];
after(async () => { await Promise.all(fakes.map((f) => f.close())); cleanup(); });

const OTHER = "https://client-dashboard.example.com", LINK = ".phd.json";
const realGit = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);

/** A computer that is signed in. Every repository has a branch `older`, from before its link was committed on `main`. */
async function computer() {
  const fake = await startFakeDashboard({ projects: [] });
  fakes.push(fake);
  const box = sandbox({ PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }), { env } = box, ids = {};
  const commit = (dir, words = "link") => { git(dir, env, "add", "-A"); git(dir, env, "commit", "-q", "--allow-empty", "-m", words); };
  const pc = {
    fake, box, env, commit,
    git: (dir, ...args) => git(dir, env, ...args),
    phd: async (cwd, ...args) => { const r = await runCli(args, { env, cwd }); return { code: r.code, said: `${r.stdout}${r.stderr}` }; },
    repository(dir, files = {}) { makeRepo(dir, env, { "package.json": "{}", ...files }); git(dir, env, "branch", "older"); return dir; },
    /** A folder that names another dashboard, as a client's does. */
    clients(dir, files = {}) { pc.repository(dir, files); writeTree(dir, { [LINK]: JSON.stringify({ project: "p_client", url: OTHER }) }); commit(dir); return dir; },
    /** What `phd` wrote is committed on `main`, and somebody goes to the branch from before it. */
    older(dir) { commit(dir); git(dir, env, "switch", "-q", "older"); assert.ok(!existsSync(path.join(dir, LINK))); return dir; },
    /** `phd` wrote nothing: Git finds no new file, and the way back to `main` is free. */
    untouched(dir) {
      assert.equal(git(dir, env, "status", "--porcelain"), "", `phd wrote into ${dir}`);
      git(dir, env, "switch", "-q", "main");
      assert.ok(existsSync(path.join(dir, LINK)));
    },
    project: (name) => fake.projects.find((p) => p.name === name),
    /** A conversation of Claude that ran in `cwd`. → its id */
    talked(cwd) { const sessionId = randomUUID(); writeTranscript(box.claudeDir, { cwd, sessionId, count: 4 }); return sessionId; },
    /** One event of a session of Claude in `cwd`, with the end of the work it leaves behind (`works`). → what the person reads, what Claude reads, and what that work was */
    async claude(event, cwd, { slow = {}, works = event !== "UserPromptSubmit", ...more } = {}) {
      updateState((s) => { delete s.lastWorker; for (const p of Object.values(s.projects)) delete p.gitAt; }, env);      // a minute passes between two states of Git
      const sessionId = ids[cwd] ??= randomUUID(), { file } = writeTranscript(box.claudeDir, { cwd, sessionId, count: 4 });
      const r = await runCli(["hook", event], { env: { ...env, CLAUDE_PROJECT_DIR: cwd, ...slow }, cwd, input: JSON.stringify({ session_id: sessionId, transcript_path: file, cwd, hook_event_name: event, ...more }) });
      const out = r.stdout ? JSON.parse(r.stdout) : {}, text = out.hookSpecificOutput?.additionalContext ?? "";
      const did = works ? (await until(() => readState(env).lastWorker)).did : null;
      return { line: out.systemMessage ?? "", text, ms: r.ms, did };
    },
    session: (cwd) => fake.sessions.get(ids[cwd]),
    /** A `git` in front of the real one, on the path of a program. */
    withGit(name, script) {
      const bin = path.join(box.root, name);
      mkdirSync(bin);
      writeFileSync(path.join(bin, "git"), `#!/bin/sh\n${script}\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
      return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    },
  };
  return pc;
}

/** The folders of a code index, without the ones that `phd` makes. */
const folders = ({ index }) => index.dirTree.children.map((d) => d.name).filter((name) => ![".phd", "phd documentation"].includes(name));

/** The product "Shop" with the services `backend` and `website`, a project each, and the folder `client`, which is linked to another dashboard. */
async function shop() {
  const pc = await computer(), at = (...rel) => path.join(pc.box.root, "Shop", ...rel);
  pc.repository(at("backend"), { "src/api.js": "export const a = 1;\n" });
  pc.repository(at("website"), { "src/page.js": "export const b = 1;\n" });
  pc.clients(at("client"), { "src/plan.js": "export const c = 1;\n" });
  const { said } = await pc.phd(at(), "link", "--all", "--yes");
  assert.match(said, /✓ Connected as /);
  return { ...pc, at, id: (name) => (name ? pc.project(`Shop ${name}`) : pc.project("Shop")).id };
}

test("a service on a branch from before its link: what Claude does there goes to its own project, and nothing is written there", async () => {
  const pc = await shop(), { at, fake, id } = pc, backend = pc.older(at("backend"));
  fake.reset(); fake.git.clear();
  const start = await pc.claude("SessionStart", backend, { source: "startup" });
  assert.match(start.text, /^\[PhD Engineer\] Shop backend \(#proj\d\) — standing brief \(start\)[\s\S]*1\. Read the card before you start\./, "the rules of the service");
  assert.doesNotMatch(start.text + start.line, /is new in|not linked/);
  assert.match((await pc.claude("UserPromptSubmit", backend, { prompt: "round the prices" })).text, /Shop backend .* standing SOP/);
  await pc.claude("Stop", backend);
  await pc.claude("SessionEnd", backend);

  assert.deepEqual(fake.prompts.map((p) => p.projectId), [id("backend")]);
  assert.equal(pc.session(backend)?.projectId, id("backend"));
  assert.deepEqual([...fake.git.keys()], [id("backend")], "the state of Git, as on every other branch");
  assert.equal(fake.git.get(id("backend"))[0].repos[0].branch, "older");
  // Git would stop at each of these files on the way back: "would be overwritten by checkout"
  assert.ok(!existsSync(path.join(backend, ".phd")) && !existsSync(path.join(backend, "CLAUDE.md")));
  pc.untouched(backend);
  assert.match((await pc.claude("SessionStart", backend, { source: "startup" })).text, /Shop backend .* standing brief/);
});

test("a client's folder on a branch from before its link stays on this computer, whoever asks", async () => {
  const pc = await shop(), { at, fake } = pc, client = at("client");
  pc.git(client, "switch", "-q", "older");
  fake.reset();
  for (const [event, more] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "the new plan" }], ["Stop"], ["SessionEnd"]]) {
    const { line, text } = await pc.claude(event, client, { ...more, works: false });
    assert.deepEqual([line, text], ["", ""], event);
  }
  const sessionId = pc.talked(path.join(client, "src"));
  await sleep(300);
  assert.deepEqual([fake.requests.length, fake.prompts.length, fake.sessions.size], [0, 0, 0]);

  assert.match((await pc.phd(at(), "sync", "--all")).said, / 0 sessions checked/);
  assert.equal(fake.sessions.size, 0, "phd sync in the folder around");
  // a Git hook of the product that starts phd sets these for every Git below it, and Git spoke of the product then
  pc.commit(at());
  await runCli(["sync"], { env: { ...pc.env, GIT_DIR: at(".git"), GIT_WORK_TREE: at() }, cwd: at() });
  assert.equal(fake.sessions.size, 0, "nor when a Git hook of that folder runs it");
  const asked = await pc.phd(at(), "sync", "--session", sessionId);
  assert.match(asked.said, /linked to another dashboard \(https:\/\/client-dashboard\.example\.com\), so nothing was sent/);
  assert.equal(fake.sessions.size, 0);
  // each of them named `phd link`, and that one changes nothing on this branch
  assert.match((await pc.phd(client, "status")).said, /this folder linked to another dashboard \(https:\S+\)\n    link +from the branch main\. This branch has no \.phd\.json, and it needs none\n/);
  assert.match((await pc.phd(client, "index")).said, /this folder's \.phd\.json on the branch main names another dashboard[\s\S]*phd link +\(link this folder to a project on \S+\. Run it on that branch\)/);
  pc.untouched(client);
});

test("phd sync, a session by its id and one that waits go to the project of the service on that branch too", async () => {
  const pc = await shop(), { at, env, fake, id } = pc, backend = pc.older(at("backend"));
  const mine = pc.talked(path.join(backend, "src")), around = pc.talked(at());
  const stored = (sessionId) => fake.sessions.get(sessionId)?.projectId;
  await pc.phd(at(), "sync");
  assert.deepEqual([stored(mine), stored(around)], [undefined, id()], "in the folder around it: that one's own");
  await pc.phd(backend, "sync");
  assert.equal(stored(mine), id("backend"));
  fake.sessions.clear(); updateState((s) => { s.sessions = {}; }, env);
  await pc.phd(at(), "sync", "--all");
  assert.deepEqual([stored(mine), stored(around)], [id("backend"), id()], "--all");
  for (const ask of [
    (sessionId) => pc.phd(at(), "sync", "--session", sessionId),
    (sessionId) => handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_sync_session", arguments: { session: sessionId } } }, { env: { ...env, CLAUDE_PROJECT_DIR: at() }, cwd: at() }),
  ]) {
    fake.sessions.clear(); updateState((s) => { s.sessions = {}; }, env);
    await ask(mine);
    assert.equal(stored(mine), id("backend"));
  }
  // noted by a hook on `main`, when there was no connection
  const waits = pc.talked(backend), { file } = writeTranscript(pc.box.claudeDir, { cwd: backend, sessionId: waits, count: 4 });
  const cfg = JSON.parse(readFileSync(path.join(pc.box.configDir, "config.json"), "utf8"));
  expectUpload(env, { url: fake.url, deviceId: cfg.deviceId }, { sessionId: waits, file, cwd: backend, root: backend, projectId: id("backend"), ended: true });
  assert.match((await pc.phd(at(), "status")).said, /waiting +1 session is not sent yet/);
  await pc.claude("SessionStart", at(), { source: "startup" });
  assert.equal(stored(waits), id("backend"));
});

test("a repository with nothing linked around it is not left out in silence", async () => {
  const pc = await computer(), blog = pc.repository(path.join(pc.box.root, "blog"));
  await pc.phd(blog, "link", "--create", "Blog");
  pc.older(blog); pc.fake.reset();
  assert.match((await pc.claude("SessionStart", blog, { source: "startup" })).text, /^\[PhD Engineer\] Blog /);
  await pc.claude("Stop", blog);
  assert.equal(pc.session(blog)?.projectId, pc.project("Blog").id);
  pc.untouched(blog);
});

test("nothing asks Git about a folder that never had a link, and only one that had is asked about", async () => {
  const pc = await shop(), { at, box } = pc, log = path.join(box.root, "git.log"), noting = pc.withGit("noting", `[ -n "$PHD_HOOK_PAYLOAD" ] || echo "$*" >> "${log}"`);
  const plain = makeRepo(at("tools"), pc.env, { "package.json": "{}" });      // a service that nobody linked yet
  const bench = path.join(box.root, "bench"), app = path.join(bench, "apps", "hr");
  writeTree(bench, { "sites/apps.txt": "hr\n", "apps/hr/hr/hooks.py": 'app_name = "hr"\n' });
  makeRepo(app, pc.env, {}); makeRepo(bench, pc.env, { ".gitignore": "/*\n!/.gitignore\n!/.phd.json\n" });
  await pc.phd(bench, "link", "--create", "Bench");
  const asked = async (cwd) => {
    rmSync(log, { force: true });
    const { text } = await pc.claude("UserPromptSubmit", cwd, { prompt: "hello", slow: noting });
    assert.match(text, /standing SOP/);
    return existsSync(log) ? readFileSync(log, "utf8") : "";
  };
  for (const cwd of [plain, app, path.join(app, "hr"), at("website"), at()]) assert.equal(await asked(cwd), "", cwd);
  const backend = pc.older(at("backend"));
  assert.match(await asked(backend), /for-each-ref/);
  // a worktree of Claude Code gets the answer of the folder around it, and this one has the file again
  pc.git(backend, "switch", "-q", "main");
  const inside = path.join(backend, ".claude/worktrees/plan");
  pc.git(backend, "worktree", "add", "-q", "-b", "plan", inside, "older");
  assert.equal(await asked(inside), "");
  // the start of a session asks only about the folders of its own product
  pc.git(at("website"), "add", "-A"); pc.git(at("website"), "commit", "-q", "-m", "link"); pc.git(at("website"), "switch", "-q", "older");
  for (const [cwd, asks] of [[bench, false], [at(), true]]) {
    await pc.claude("SessionStart", cwd, { source: "startup" });
    rmSync(log, { force: true });
    assert.match((await pc.claude("SessionStart", cwd, { source: "startup", slow: noting })).text, /standing brief/);
    assert.equal(existsSync(log) && /for-each-ref/.test(readFileSync(log, "utf8")), asks, cwd);
  }
  // nor does the note of such a folder count instead: somebody can have taken the link out by hand
  rmSync(path.join(backend, LINK));
  assert.deepEqual(knownLinks(readState(pc.env), { url: pc.fake.url }, pc.env, () => false).map((l) => l.root).sort(), [at(), bench].sort());
});

test("Git that does not answer costs a second at most: the note of this computer counts, and never the folder around", async () => {
  const pc = await shop(), { at, fake, id } = pc, backend = pc.older(at("backend")), client = at("client");
  const slow = pc.withGit("slow", `[ -n "$PHD_HOOK_PAYLOAD" ] || case "$*" in *for-each-ref*|*cat-file*|*rev-list*) exec sleep 8;; esac`);
  const first = await pc.claude("UserPromptSubmit", backend, { prompt: "hello", slow });
  assert.match(first.text, /Shop backend .* standing SOP/);
  assert.ok(first.ms < 3500, `${first.ms} ms`);
  assert.match((await pc.claude("SessionStart", backend, { source: "startup", slow })).text, /^\[PhD Engineer\] Shop backend /);
  assert.ok(!existsSync(path.join(backend, LINK)) && !existsSync(path.join(backend, "CLAUDE.md")), "nor is anything written while nobody knows which branch has the link");
  // of the client's folder this computer knows only that it had a link of its own
  pc.git(client, "switch", "-q", "older");
  fake.reset(); fake.prompts.length = 0;
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) assert.equal((await pc.claude(event, client, { source: "startup", prompt: "the plan", slow, works: false })).text, "", event);
  await sleep(300);
  assert.deepEqual([fake.requests.length, fake.prompts.length], [0, 0]);
  const env = { ...pc.env, ...slow }, sessionId = pc.talked(client);
  assert.match((await runCli(["status"], { env, cwd: client })).stdout, /this folder linked by another branch, and Git did not say in time to which project\n    link +from another branch\./);
  assert.match((await runCli(["index"], { env, cwd: client })).stderr, /Git did not say in time what the link of this folder names, so nothing was done\n +fix: run the command again/);
  await runCli(["sync"], { env, cwd: at() });
  assert.equal(fake.sessions.get(sessionId), undefined);
  await runCli(["index"], { env, cwd: at() });
  assert.deepEqual(folders(fake.index.get(id())), []);
  const plan = (await runCli(["link", "--all", "--check"], { env, cwd: at() })).stdout;
  assert.match(plan, /backend +is linked to Shop backend #proj\d, by another branch /);
  assert.match(plan, /client +left out: Git did not say in time what its link names\. Run phd link --all again/);
  assert.doesNotMatch(plan, /a new project/);
  assert.match((await runCli(["unlink", "--check"], { env, cwd: at() })).stdout, /client +has a link of its own, by another branch /);
  assert.deepEqual(readState(pc.env).projects[id()].apart.sort(), ["backend", "client", "website"]);
});

test("a link that somebody took out counts as before: the folder belongs to the one around it", async () => {
  const pc = await shop(), { at, env, fake, id } = pc, cfg = { url: fake.url }, says = (dir) => activeLink(dir, cfg, env).link?.project;
  const [backend, website] = [at("backend"), at("website")];
  for (const dir of [backend, website]) pc.commit(dir);
  // deleted in the folder, and nobody committed that
  rmSync(path.join(backend, LINK));
  assert.equal(says(backend), id());
  // committed on this branch, while another branch still has it
  pc.git(website, "branch", "feature");
  pc.git(website, "rm", "-q", LINK); pc.commit(website, "take the link out");
  assert.equal(says(website), id());
  // and with it for everybody: `feature` still has the file, and on each older branch it brought the link back
  pc.git(website, "switch", "-q", "older");
  assert.match((await pc.phd(website, "status")).said, /this folder Shop #proj\d /);
  // a branch that is not the usual one speaks only for itself
  const tools = pc.repository(at("tools"));
  await pc.phd(tools, "link", "--create", "Tools"); pc.commit(tools);
  pc.git(tools, "switch", "-q", "-c", "trial"); pc.git(tools, "rm", "-q", LINK); pc.commit(tools, "try it without");
  assert.equal(says(tools), id());
  pc.git(tools, "switch", "-q", "older");
  assert.match((await pc.phd(tools, "status")).said, /this folder Tools /);
  // no branch has it any more
  const gone = pc.repository(at("gone"));
  await pc.phd(gone, "link", "--create", "Gone");
  assert.equal(says(gone), pc.project("Gone").id);
  rmSync(path.join(gone, LINK));
  assert.equal(says(gone), id());
});

test("of several branches the project that this computer noted counts, else the newest, and a file that says nothing never the folder around", async () => {
  const pc = await shop(), { at, env, fake, id } = pc, cfg = { url: fake.url }, dir = pc.repository(at("payments"));
  const branch = (name, text, day) => {
    pc.git(dir, "switch", "-q", "-c", name, "older"); writeFileSync(path.join(dir, LINK), text);
    git(dir, { ...env, GIT_COMMITTER_DATE: `2026-01-0${day}T10:00:00Z` }, "add", "-A"); git(dir, { ...env, GIT_COMMITTER_DATE: `2026-01-0${day}T10:00:00Z` }, "commit", "-q", "-m", name);
    pc.git(dir, "switch", "-q", "older");
  };
  const file = (project, url = fake.url) => JSON.stringify({ project, url });
  const child = async () => {      // each question in a program of its own, because the answer of Git counts for a moment
    const r = await runCli(["status"], { env, cwd: dir });
    return /this folder (.+)/.exec(r.stdout)[1];
  };
  updateState((s) => { s.projects[id()].apart.push("payments"); }, env);
  branch("broken", "{", 1);
  assert.match(await child(), /^not linked/);
  branch("first", file("p_first"), 2); branch("second", file("p_second"), 3);
  assert.match(await child(), /^p_second /, "the newest");
  updateState((s) => { s.links[dir] = { projectId: "p_first", url: fake.url }; }, env);
  assert.match(await child(), /^p_first /, "the one that this computer noted");
  updateState((s) => { s.links[dir].projectId = "p_gone"; }, env);
  assert.match(await child(), /^p_second /, "no branch names that one any more");
  branch("client", file("p_second", OTHER), 4);
  assert.match(await child(), /^linked to another dashboard/);
  assert.equal(activeLink(dir, cfg).link.project, id(), "without the notes it answers as before");
});

test("every command says which branch has the link, and none of them writes into the folder", async () => {
  const pc = await shop(), { at, fake } = pc, backend = pc.older(at("backend")), before = { ...fake.projects };
  assert.match((await pc.phd(backend, "status")).said, /this folder Shop backend #proj\d .*\n    link +from the branch main\. This branch has no \.phd\.json, and it needs none\n/);
  const doctor = (await pc.phd(backend, "doctor")).said;
  assert.match(doctor, /✓ this folder is linked to project Shop backend \(.*backend\), by the branch main\n/);
  assert.doesNotMatch(doctor, /SOP\.md is missing/);

  const link = await pc.phd(backend, "link");
  assert.equal(link.code, 0);
  assert.match(link.said, /This folder is linked to Shop backend #proj\d already, by the branch main\. There is nothing to do here\.\n +To have the file \.phd\.json on this branch too, run git merge main\. That brings all other work of that branch here too\.\n/);
  for (const args of [["--project", "Shop"], ["--create", "Another"]]) {
    const r = await pc.phd(backend, "link", ...args);
    assert.equal(r.code, 1);
    assert.match(r.said, /The link of this folder is on the branch main, not on this one\. Nothing was changed\n.*run this command on that branch/);
  }
  for (const args of [["link", "--unlink"], ["unlink", "--yes", "--keep"]]) {
    const r = await pc.phd(backend, ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.said, /The link of this folder is on the branch main, not on this one, so phd cannot take it out here\. Run this command on that branch/);
  }
  for (const args of [["backend"], ["--all"]]) {
    const r = await pc.phd(at(), "unlink", ...args, "--yes", "--keep");
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.said, /backend: The link of this folder is on the branch main, .* Nothing was changed\n/);
  }
  assert.ok(existsSync(at("website", LINK)) && existsSync(at(LINK)), "nor is another one of them taken out");
  const docs = await pc.phd(backend, "docs", "sync");
  assert.equal(docs.code, 1);
  assert.match(docs.said, /The link of this folder is on the branch main, not on this one, so its pages wait until you are on that branch\. To bring it here, run git merge main\. That brings all other work of that branch here too\. Then run phd docs sync\./);
  assert.deepEqual({ ...fake.projects }, before, "no project came or went");
  assert.equal([...fake.devices.values()][0].paths[pc.id("backend")], backend, "and Devices still names the folder");
  pc.untouched(backend);
});

test("phd link --all sees the service as linked: no second project, nobody calls it new, and nothing is written there", async () => {
  const pc = await shop(), { at, fake } = pc, backend = pc.older(at("backend")), names = fake.projects.map((p) => p.name);
  pc.git(at("client"), "switch", "-q", "older");
  const plan = (await pc.phd(at(), "link", "--all", "--check")).said;
  assert.match(plan, /1 +backend +is linked to Shop backend #proj\d, by the branch main /);
  assert.match(plan, /client +left out: its \.phd\.json on the branch main names another dashboard/);
  assert.doesNotMatch(plan, /a new project|run phd link in/);
  assert.doesNotMatch((await pc.phd(at(), "status")).said + (await pc.phd(backend, "status")).said, / new /);
  updateState((s) => { delete s.links[backend].posted; }, pc.env);      // as after a run that was cut off: there would be something to do for the folder
  assert.match((await pc.phd(at(), "link", "--all", "--yes")).said, /Everything else is linked already\. Nothing was changed\./);
  assert.deepEqual(fake.projects.map((p) => p.name), names);
  pc.untouched(backend);
  pc.untouched(at("client"));
});

test("the folder of the product on a branch from before its link: a service that comes there is linked, and nothing is written into the folder itself", async () => {
  const pc = await computer(), at = (...rel) => path.join(pc.box.root, "Shop", ...rel);
  pc.repository(at(), { ".gitignore": "/backend/\n/booking/\n" }); pc.repository(at("backend"));
  await pc.phd(at(), "link", "--all", "--yes");
  pc.older(at());
  assert.match((await pc.claude("SessionStart", at(), { source: "startup" })).text, /^\[PhD Engineer\] Shop /);
  pc.repository(at("booking"));
  const talked = (await talkToCli(["link", "--all"], { env: pc.env, cwd: at(), answers: ["0", "Another name", "n"] })).stdout;
  assert.match(talked, /The link of this folder is on the branch main, not on the one that is checked out\. To change it, go to that branch first\./);
  const { said } = await pc.phd(at(), "link", "--all", "--yes");
  assert.match(said, /booking +a new project "Shop booking"[\s\S]*This folder +is linked to Shop #proj\d, by the branch main\n[\s\S]*✓ Connected as Shop/);
  assert.ok(existsSync(at("booking", LINK)));
  assert.match((await pc.phd(at(), "link", "--all")).said, /Everything is linked already\. Nothing was changed\./);
  pc.untouched(at());
});

test("a link that only the branch on the server has counts too, and the way to it names that branch", async () => {
  const pc = await shop(), { at, box, env } = pc, backend = at("backend"), server = path.join(box.root, "server.git");
  pc.commit(backend);
  git(box.root, env, "clone", "-q", "--bare", backend, server);
  pc.git(backend, "remote", "add", "origin", server); pc.git(backend, "fetch", "-q", "origin");
  pc.git(backend, "switch", "-q", "older"); pc.git(backend, "branch", "-q", "-D", "main");
  assert.match((await pc.phd(backend, "status")).said, /this folder Shop backend .*\n    link +from the branch origin\/main\./);
  assert.match((await pc.phd(backend, "link")).said, /run git merge origin\/main\./);
  pc.git(backend, "merge", "-q", "origin/main");
  assert.ok(existsSync(path.join(backend, LINK)));
  assert.doesNotMatch((await pc.phd(backend, "status")).said, / link +from/);
});

test("the code index of the product leaves out a service and a client's folder on such a branch, and remembers them", async () => {
  const pc = await shop(), { at, fake, id } = pc;
  pc.older(at("backend")); pc.git(at("client"), "switch", "-q", "older");
  for (const _ of [1, 2]) {      // the second one reads what the first one noted
    assert.equal((await pc.phd(at(), "index")).code, 0);
    assert.deepEqual(folders(fake.index.get(id())), []);
  }
  assert.deepEqual(readState(pc.env).projects[id()].apart.sort(), ["backend", "client", "website"]);
  assert.equal((await pc.phd(at("backend"), "index")).code, 0);
  assert.ok(folders(fake.index.get(id("backend"))).includes("src"), "and its own index is sent as on every other branch");
});

test("before a push the account of the service is looked up, not that of the product", async () => {
  const pc = await shop(), { at, id } = pc, backend = pc.older(at("backend")), push = async (cwd) => {
    const r = await runCli(["hook", "PreToolUse", "--phd-managed"], { env: pc.env, cwd, input: JSON.stringify({ session_id: randomUUID(), cwd, permission_mode: "default", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push" } }) });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : "";
  };
  pc.git(backend, "remote", "add", "origin", "https://sam-private@github.com/demo-work/backend.git");
  updateState((s) => {
    s.projects[id()].gitAccounts = { project: { account: "sam-private", repository: null }, apps: {}, at: new Date().toISOString() };
    s.projects[id("backend")].gitAccounts = { project: { account: "demo-work", repository: "github.com/demo-work/backend" }, apps: {}, at: new Date().toISOString() };
  }, pc.env);
  assert.match(await push(backend), /uses demo-work/);
});

test("a second working copy beside its service, on a branch from before the link, belongs to the service", async () => {
  const pc = await shop(), { at, env, fake, id } = pc, backend = at("backend"), tree = at("backend-fix");
  pc.commit(backend);
  pc.git(backend, "worktree", "add", "-q", "-b", "fix", tree, "older");
  fake.reset(); fake.git.clear();
  assert.match((await pc.claude("SessionStart", tree, { source: "startup" })).text, /Shop backend .* standing brief[\s\S]*second working copy \(git worktree\) of .*backend:/);
  await pc.claude("Stop", tree);
  assert.equal(pc.session(tree)?.projectId, id("backend"));
  assert.deepEqual([...fake.git.keys()], [], "and nothing of its files before the merge");
  assert.equal(git(tree, env, "status", "--porcelain"), "");
  // where Claude Code makes them, the folder around is the service itself
  const inside = path.join(backend, ".claude/worktrees/plan");
  pc.git(backend, "worktree", "add", "-q", "-b", "plan", inside, "older");
  assert.equal(activeLink(inside, { url: fake.url }, env).link.root, backend);
});

test("a client's app of a bench: nothing of it goes up with the report of the bench, also on a branch from before its link", async () => {
  const pc = await computer(), { env, fake } = pc, bench = path.join(pc.box.root, "bench"), app = (name) => path.join(bench, "apps", name);
  writeTree(bench, { "sites/apps.txt": "hr\nclient_app\n", ".gitignore": "/*\n!/.gitignore\n!/.phd.json\n" });
  for (const name of ["hr", "client_app"]) writeTree(app(name), { [`${name}/hooks.py`]: `app_name = "${name}"\n`, [`${name}/modules.txt`]: "Plan\n" });
  pc.repository(app("hr")); pc.clients(app("client_app"));
  makeRepo(bench, env, {});
  await pc.phd(bench, "link", "--create", "Bench");
  const id = pc.project("Bench").id;
  await pc.phd(bench, "index");
  pc.git(app("client_app"), "switch", "-q", "older");
  writeTree(app("client_app"), { "secret-plan.md": "# Plan\n" });
  fake.git.clear();
  assert.equal((await pc.phd(bench, "git")).code, 0);
  const report = fake.git.get(id).at(-1).repos.find((r) => r.app === "client_app");
  assert.deepEqual([report.log, report.changed], [[], []]);
  assert.equal(activeLink(app("client_app"), { url: fake.url }, env).reason, "other-dashboard");
});

test("a bench on a branch from before its link names no command that does nothing there", async () => {
  const pc = await computer(), bench = path.join(pc.box.root, "bench");
  writeTree(bench, { "sites/apps.txt": "hr\n", "apps/hr/hr/hooks.py": 'app_name = "hr"\n' });
  makeRepo(path.join(bench, "apps/hr"), pc.env, {});
  writeTree(bench, { ".gitignore": "/apps/\n/sites/apps.txt\n" });
  makeRepo(bench, pc.env, {}); pc.git(bench, "branch", "older");
  // Git would take the passwords of a site, and on `main` this command changes that
  assert.match((await pc.phd(bench, "link", "--create", "Bench")).said + (await pc.phd(bench, "status")).said, /does not leave out its passwords +→ phd link --all/);
  await pc.phd(bench, "link", "--all", "--yes");
  pc.older(bench);
  assert.doesNotMatch((await pc.phd(bench, "status")).said + (await pc.phd(bench, "doctor")).said, /does not leave out its passwords/);
  const { line, text } = await pc.claude("SessionStart", bench, { source: "startup" });
  assert.match(text, /^\[PhD Engineer\] Bench /);
  assert.equal(line, "");
  assert.match((await pc.phd(bench, "link", "--all")).said, /This folder +is linked to Bench #proj\d, by the branch main\n[\s\S]*Nothing was changed\./);
  pc.untouched(bench);
});

test("what a person unlinked stays unlinked, although another branch still has the file", async () => {
  const pc = await shop(), { at, env, fake, id } = pc, backend = at("backend");
  pc.commit(backend);
  pc.git(backend, "branch", "feature");
  assert.equal((await pc.phd(backend, "unlink", "--yes", "--keep")).code, 0);
  pc.commit(backend, "not linked any more");
  pc.git(backend, "switch", "-q", "older");
  assert.equal(activeLink(backend, { url: fake.url }, env).link.project, id(), "it belongs to the folder around it, as before");
  assert.doesNotMatch((await pc.phd(backend, "status")).said, /Shop backend/);
});
