/**
 * Library skills that keep themselves current: what a Claude Code SessionStart does about them.
 *
 * The hook is run exactly as Claude Code runs it (`phd hook SessionStart`, JSON on stdin) against
 * the fake dashboard, in a sandboxed home; the detached worker is waited for through state.json.
 *
 * What is proven here, because nobody watches this code run on a person's machine:
 *  · the brief is printed whatever the skills question does (slow, failing, turned off);
 *  · skills are touched only when something is behind — a normal session start looks for new pages and
 *    leaves them alone;
 *  · an unattended update never replaces the person's edits, and never brings back a skill they
 *    removed by hand;
 *  · an update that was cut short between its first file and its marker finishes next time
 *    instead of reading as "you changed files" for ever.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readConfigFile, saveConfig } from "../lib/config.mjs";
import { SKILL_MARKER_FILE } from "../lib/skillPaths.mjs";
import { readState } from "../lib/state.mjs";
import { cleanup, makeRepo, runCli, sandbox, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A, writeTranscript } from "./helpers/transcripts.mjs";

const DEVICE = "dev_dddddddddddddddddddddddd";
const V1 = { "SKILL.md": "---\nname: demo-skill\ndescription: A demo.\n---\n# Demo\n", "references/guide.md": "guide one\n", "scripts/run.sh": "echo one\n" };
const V2 = { "SKILL.md": V1["SKILL.md"], "references/guide.md": "guide two\n", "references/new/deep.md": "new in two\n" };
let fake, box, repo, transcript;

const skills = (args = [], opts = {}) => runCli(["skills", ...args], { env: box.env, cwd: repo, ...opts });
const start = (opts = {}) => runCli(["hook", "SessionStart"], {
  env: { ...box.env, CLAUDE_PROJECT_DIR: repo, ...(opts.env ?? {}) }, cwd: repo,
  input: JSON.stringify({ session_id: SESSION_A, transcript_path: transcript.file, cwd: repo, hook_event_name: "SessionStart", source: "startup" }),
});
const userDir = (name, ...rest) => path.join(box.claudeDir, "skills", name, ...rest);
const read = (name, ...rest) => readFileSync(userDir(name, ...rest), "utf8");
const marker = (name) => JSON.parse(readFileSync(userDir(name, SKILL_MARKER_FILE), "utf8"));
const syncCalls = () => fake.calls("/api/skills/sync", "POST").length;
const fileCalls = (name = "demo-skill") => fake.calls(`/api/skills/${name}/file`, "GET").map((q) => q.query.path).sort();
const worker = () => readState(box.env).lastWorker ?? null;
/** The worker of `kind` that finished after `since` (an ISO time, or null for "any"). */
const workerDone = (kind, since = null) => until(() => { const w = worker(); return w && w.kind === kind && w.at !== since ? w : null; });
/** The worker of the last session start looked for new pages and did nothing about skills. */
const onlyPages = async (since, why) => {
  const w = await workerDone("docs", since);
  assert.ok(w?.ok, why);
  assert.deepEqual(w.did, [], why);
  return w.at;
};
const brief = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(async () => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.sessions.clear(); fake.links.length = 0; fake.skills.clear(); fake.skillTamper.clear(); fake.installs.clear();
  fake.manifestPatch = null; fake.syncAnswer = null; fake.failNext.length = 0; fake.slowPaths.clear(); fake.down = false; fake.delayMs = 0;
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n", ".phd.json": JSON.stringify({ project: "p_shop", url: fake.url }) });
  transcript = writeTranscript(box.claudeDir, { cwd: repo, count: 2 });
  fake.skills.set("demo-skill", { description: "A demo skill for the tests.", seq: 1, label: "v1", files: { ...V1 } });
});

/** A machine the dashboard already knows: the first session start has registered it and posted the link. */
async function known() {
  const r = await start();
  assert.equal(r.code, 0, r.stderr);
  const w = await workerDone("start");
  assert.ok(w?.ok, JSON.stringify(w));
  fake.reset();
  return w.at;
}

test("nothing behind: the brief is printed, the dashboard learns what is installed, and no skill is touched", async () => {
  await skills(["install", "demo-skill"]);
  const before = await known();
  const r = await start();
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  assert.match(brief(r), /Standing operating procedure|SOP|shop/i);
  assert.equal(syncCalls(), 1, "one question, asked beside the brief");
  assert.deepEqual(fake.installs.get(DEVICE).map((i) => [i.name, i.seq, i.scope]), [["demo-skill", 1, "user"]]);
  await onlyPages(before, "nothing was behind");
  assert.deepEqual(fileCalls(), []);
});

test("a skill that is behind is updated by the worker — after the brief, only what differs, and the dashboard hears the result", async () => {
  await skills(["install", "demo-skill"]);
  const before = await known();
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });

  const r = await start();
  assert.equal(r.code, 0);
  assert.ok(brief(r).length > 20, "the brief does not wait for a download");
  const w = await workerDone("skills", before);
  assert.ok(w?.ok, JSON.stringify(w));
  assert.deepEqual(w.did, ["skills:1"]);
  assert.equal(read("demo-skill", "references", "guide.md"), "guide two\n");
  assert.equal(read("demo-skill", "references", "new", "deep.md"), "new in two\n");
  assert.equal(existsSync(userDir("demo-skill", "scripts")), false, "the file v2 dropped is gone, and its empty folder with it");
  assert.equal(marker("demo-skill").seq, 2);
  assert.deepEqual(fileCalls(), ["references/guide.md", "references/new/deep.md"]);
  assert.equal(fake.installs.get(DEVICE)[0].digest, marker("demo-skill").digest, "the last report carries the new version");
  assert.deepEqual(readState(box.env).skillsRun.updated, ["demo-skill"]);
  assert.deepEqual(readdirSync(path.join(box.claudeDir, "skills")), ["demo-skill"], "no staging folder is left behind");

  const s = await skills(["status"]);
  assert.match(s.stdout, /demo-skill\s+up to date/);
  assert.match(s.stdout, /at session start: on/);
  assert.match(s.stdout, /last run by itself: \d+s ago — updated demo-skill/);
});

test("the person's edit is NEVER replaced by an unattended update: the skill is left alone, and `phd skills status` says so", async () => {
  await skills(["install", "demo-skill"]);
  const before = await known();
  writeFileSync(userDir("demo-skill", "references", "guide.md"), "my own notes\n");
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });

  assert.equal((await start()).code, 0);
  const w = await workerDone("skills", before);
  assert.ok(w?.ok, JSON.stringify(w));
  assert.deepEqual(w.did, ["skills:0:skipped 1"]);
  assert.equal(read("demo-skill", "references", "guide.md"), "my own notes\n");
  assert.equal(read("demo-skill", "scripts", "run.sh"), "echo one\n", "nothing else of v1 was touched either");
  assert.equal(marker("demo-skill").seq, 1);
  assert.deepEqual(fileCalls(), [], "nothing was even downloaded");
  const run = readState(box.env).skillsRun;
  assert.equal(run.skipped[0].name, "demo-skill");
  assert.match(run.skipped[0].why, /you changed files/);

  const s = await skills(["status"]);
  assert.match(s.stdout, /changed by you: references\/guide\.md/);
  assert.match(s.stdout, /left alone: demo-skill — you changed files in it/);
});

test("install-on-every-computer: the skill arrives for the person; removed by hand it stays away; installed by hand the no is taken back", async () => {
  const before = await known();
  fake.skills.set("house-rules", { description: "Rules of the house.", seq: 3, label: "v3", autoInstall: true, files: { "SKILL.md": "---\nname: house-rules\ndescription: Rules.\n---\n" } });

  assert.equal((await start()).code, 0);
  let w = await workerDone("skills", before);
  assert.ok(w?.ok, JSON.stringify(w));
  assert.equal(marker("house-rules").seq, 3);
  assert.equal(existsSync(userDir("demo-skill")), false, "a skill nobody marked is not installed by itself");
  assert.deepEqual(readState(box.env).skillsRun.installed, ["house-rules"]);

  const rm = await skills(["remove", "house-rules"]);
  assert.equal(rm.code, 0, rm.stderr + rm.stdout);
  assert.equal(existsSync(userDir("house-rules")), false);
  assert.deepEqual(readConfigFile(box.env).skillsDeclined, ["house-rules"]);

  fake.reset();
  assert.equal((await start()).code, 0);
  assert.equal(syncCalls(), 1);
  await onlyPages(w.at, "the only skill on offer is one this person removed");
  assert.equal(existsSync(userDir("house-rules")), false);
  assert.match((await skills(["status"])).stdout, /because you removed it: house-rules/);

  const again = await skills(["install", "house-rules"]);
  assert.equal(again.code, 0, again.stderr + again.stdout);
  assert.equal(readConfigFile(box.env).skillsDeclined, undefined);
});

test("a new machine: the first session start registers it, then installs what the library marks for every computer", async () => {
  fake.skills.set("house-rules", { seq: 1, label: "v1", autoInstall: true, files: { "SKILL.md": "---\nname: house-rules\ndescription: Rules.\n---\n" } });
  assert.equal(fake.devices.size, 0);
  const r = await start();
  assert.equal(r.code, 0);
  const w = await workerDone("start");
  assert.ok(w?.ok, JSON.stringify(w));
  assert.deepEqual(w.did, ["device", "link", "git:1", "accounts:1", "skills:1"]);
  assert.equal(marker("house-rules").library, fake.url);
});

test("phd skills auto off: a session start asks nothing about skills and updates nothing; on again restores it", async () => {
  await skills(["install", "demo-skill"]);
  const before = await known();
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });

  const off = await skills(["auto", "off"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /at session start: off/);
  assert.equal(readConfigFile(box.env).skillsAuto, false);
  assert.equal(readConfigFile(box.env).token, TEST_TOKEN, "the rest of the config is untouched");

  const r = await start();
  assert.ok(brief(r).length > 20);
  await onlyPages(before);
  assert.equal(syncCalls(), 0);
  assert.equal(marker("demo-skill").seq, 1);

  // by hand still works while it is off
  const up = await skills(["update"]);
  assert.match(up.stdout, /demo-skill\s+v1 → v2/);

  const on = await skills(["auto", "on"]);
  assert.match(on.stdout, /at session start: on/);
  assert.equal(readConfigFile(box.env).skillsAuto, undefined);
  const bad = await skills(["auto", "sometimes"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr + bad.stdout, /takes on or off/);
});

test("the brief never waits for, or breaks on, the skills answer: a slow one is dropped, a failing one is swallowed", async () => {
  await skills(["install", "demo-skill"]);
  const before = await known();
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });

  fake.slowPaths.set("/api/skills/sync", 2500);
  const t0 = Date.now();
  let r = await start();
  const took = Date.now() - t0;
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  assert.ok(brief(r).length > 20);
  assert.ok(took < 2300, `the hook printed the brief without waiting for the slow answer (${took} ms)`);
  const at = await onlyPages(before, "an answer that came too late starts nothing — the next session start asks again");

  fake.slowPaths.clear();
  fake.failNext.push({ match: /^POST \/api\/skills\/sync$/, status: 500, times: 1 });
  r = await start();
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  assert.ok(brief(r).length > 20);
  await onlyPages(at);
  assert.equal(marker("demo-skill").seq, 1);
});

test("an update that was cut short (new bytes in place, old marker) finishes on the next run — it is not mistaken for the person's edits", async () => {
  await skills(["install", "demo-skill"]);
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });
  // exactly what a process killed between the moves and the marker leaves behind
  rmSync(userDir("demo-skill", "scripts", "run.sh"));
  writeFileSync(userDir("demo-skill", "references", "guide.md"), V2["references/guide.md"]);
  mkdirSync(userDir("demo-skill", "references", "new"));
  writeFileSync(userDir("demo-skill", "references", "new", "deep.md"), V2["references/new/deep.md"]);
  assert.equal(marker("demo-skill").seq, 1);

  fake.reset();
  const r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ demo-skill\s+v1 → v2/);
  assert.deepEqual(fileCalls(), [], "every file already held the new bytes: nothing is downloaded twice");
  const m = marker("demo-skill");
  assert.equal(m.seq, 2);
  assert.deepEqual(Object.keys(m.files).sort(), Object.keys(V2).sort());
  assert.equal(m.files["references/new/deep.md"], createHash("sha256").update(V2["references/new/deep.md"]).digest("hex"));
  assert.match((await skills(["status"])).stdout, /demo-skill\s+up to date/);
});

test("…but a real edit beside the half-applied files still stops the update, and only the edit is named", async () => {
  await skills(["install", "demo-skill"]);
  fake.skills.set("demo-skill", { autoInstall: true, seq: 2, label: "v2", files: { ...V2 } });
  writeFileSync(userDir("demo-skill", "references", "guide.md"), V2["references/guide.md"]);   // already the new bytes
  writeFileSync(userDir("demo-skill", "SKILL.md"), "mine\n");                                   // the person's edit
  const r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /demo-skill\s+skipped.*you changed files in it/);
  assert.match(r.stdout, /\n\s+SKILL\.md\n/);
  assert.doesNotMatch(r.stdout, /references\/guide\.md/);
  assert.equal(read("demo-skill", "SKILL.md"), "mine\n");
  assert.equal(marker("demo-skill").seq, 1);
});

test("sync downloads only selected global skills, repairs missing files, leaves project copies alone and uploads nothing", async () => {
  assert.equal((await skills(["install","demo-skill","--project"])).code, 0);
  const global = userDir("demo-skill");
  const project = path.join(repo,".claude","skills","demo-skill","references","guide.md");
  fake.skills.set("manual", {seq:1, files:{"SKILL.md":"manual\n"}});
  const run = async () => {
    const r = await skills(["sync"], {cwd:box.root});
    assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.ok(!existsSync(userDir("manual")));
  };
  await run();
  assert.ok(!existsSync(global));
  fake.skills.get("demo-skill").autoInstall = true;
  await run();
  assert.equal(marker("demo-skill").seq,1);
  fake.skills.set("demo-skill", {seq:2, autoInstall:true, files:{...V2}});
  await run();
  assert.equal(read("demo-skill","references","guide.md"),"guide two\n");
  assert.equal(readFileSync(project,"utf8"),"guide one\n");
  rmSync(userDir("demo-skill","SKILL.md"));
  await run();
  assert.equal(read("demo-skill","SKILL.md"),V2["SKILL.md"]);
  fake.skills.set("demo-skill", {seq:3, autoInstall:false, files:{...V1}});
  await run();
  assert.equal(marker("demo-skill").seq,2);
  assert.equal((await skills(["auto","off"])).code,0);
  assert.equal((await skills(["update","demo-skill"])).code,0);
  assert.equal(marker("demo-skill").seq,3);
  assert.equal(fake.calls("/api/skills/uploads","POST").length,0);
});

test("sync registers matching files only, preserves private files and refuses a different same-name folder", async () => {
  for (const [f,data] of Object.entries(V1)) {
    const file = userDir("demo-skill",f);
    mkdirSync(path.dirname(file), {recursive:true});
    writeFileSync(file,data);
  }
  writeFileSync(userDir("demo-skill","private.txt"),"mine");
  writeFileSync(userDir("demo-skill","SKILL.md"),"my guide");
  fake.skills.get("demo-skill").autoInstall = true;
  const blocked = await skills(["sync"]);
  assert.equal(blocked.code,1);
  assert.equal(read("demo-skill","SKILL.md"),"my guide");
  assert.ok(!existsSync(userDir("demo-skill",SKILL_MARKER_FILE)));
  writeFileSync(userDir("demo-skill","SKILL.md"),V1["SKILL.md"]);
  assert.equal((await skills(["sync"])).code,0);
  assert.equal(marker("demo-skill").seq,1);
  assert.equal(fileCalls().length,0);
  fake.skills.set("demo-skill",{seq:2,autoInstall:true,files:{...V2}});
  assert.equal((await skills(["sync"])).code,0);
  assert.equal(marker("demo-skill").seq,2);
  assert.equal(read("demo-skill","private.txt"),"mine");
});

test("a dashboard without explicit auto-sync consent cannot trigger automatic updates", async () => {
  assert.equal((await skills(["download","demo-skill"])).code,0);
  fake.skills.set("demo-skill",{seq:2,files:{...V2}});
  fake.syncAnswer = {updates:[{name:"demo-skill",seq:2}],autoInstall:[{name:"manual"}]};
  assert.equal((await skills(["sync"])).code,0);
  assert.equal(marker("demo-skill").seq,1);
  assert.ok(!existsSync(userDir("manual")));
});

test("background sync installs a marked skill without a project link and stops on request", async () => {
  assert.equal((await skills(["sync"], {cwd:box.root})).code,0);
  fake.skills.get("demo-skill").autoInstall = true;
  const phd = (...args) => runCli(["context",...args],{env:box.env,cwd:box.root});
  const lock = path.join(box.configDir,"locks","docs-watch");
  assert.equal((await phd("start")).code,0);
  try {
    await until(() => existsSync(userDir("demo-skill",SKILL_MARKER_FILE)),{timeoutMs:5000});
    assert.equal(marker("demo-skill").seq,1);
  } finally {
    await phd("stop");
    await until(() => !existsSync(lock));
  }
  assert.ok(!existsSync(lock));
});

test("`phd skills auto on` is about skills at session start: it does not switch background sync on", async () => {
  assert.match((await skills(["auto","on"])).stdout,/only marked global skills update, when a session starts\)?\n/);
  assert.ok(!existsSync(path.join(box.configDir,"locks","docs-watch")));
});
