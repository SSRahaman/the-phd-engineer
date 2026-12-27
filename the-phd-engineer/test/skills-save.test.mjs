/**
 * `phd_save_skill`, the local MCP tool with which Claude writes a skill here and sends it.
 *
 * Called as Claude Code calls it (`handleMessage`), over real HTTP against the fake dashboard. What is
 * proven: a sent version waits for the owner; one wrong file means nothing is written; no link is
 * followed; nothing that runs by itself is written; replaced files are kept; two changes that meet stop.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { handleMessage } from "../lib/mcp.mjs";
import { configDir } from "../lib/paths.mjs";
import { SKILL_MARKER_FILE } from "../lib/skillPaths.mjs";
import { cleanup, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

const DEVICE = "dev_dddddddddddddddddddddddd", NAME = "field-notes";
const md = (text = "# Notes", more = "") => `---\nname: ${NAME}\ndescription: Notes from the field.\n${more}---\n${text}\n`;
const V1 = { "SKILL.md": md(), "references/guide.md": "guide one\n", "old.md": "old\n" };

let fake, box, root, folder;
const list = (files) => Object.entries(files).map(([p, content]) => ({ path: p, content }));
async function save(args) {
  const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_save_skill", arguments: { name: NAME, ...args } } }, { env: box.env, cwd: box.root });
  return { error: r.result.isError === true, text: r.result.content[0].text };
}
const everything = (dir) => (existsSync(dir) ? Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [path.relative(dir, f), readFileSync(f, "utf8")])) : {});
const here = () => { const all = everything(folder); delete all[SKILL_MARKER_FILE]; return all; };
const waiting = () => Object.fromEntries(Object.entries(fake.pending.get(NAME)?.files ?? {}).map(([p, b]) => [p, b.toString("utf8")]));
const publishV = (seq, files) => { fake.arrive(NAME, { seq, label: `v${seq}`, files: { ...files } }); fake.publish(NAME); };
const backups = () => everything(path.join(configDir(box.env), "skill-backups"));
async function installed() {
  publishV(1, V1);
  assert.equal((await runCli(["skills", "sync", NAME], { env: box.env, cwd: box.root })).code, 0);
}

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.skills.clear(); fake.pending.clear(); fake.history.clear(); fake.uploads.clear();
  fake.devices.set(DEVICE, { id: DEVICE, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  box.env.CLAUDE_CONFIG_DIR = path.join(box.root, "claude");
  root = path.join(box.root, "claude", "skills");
  folder = path.join(root, NAME);
});

test("create: written here, sent, and it waits for the owner; no project is needed", async () => {
  const r = await save({ files: list(V1), note: "first cut" });
  assert.ok(!r.error, r.text);
  assert.deepEqual(here(), V1);
  assert.deepEqual(waiting(), V1);
  assert.ok(!fake.skills.has(NAME), "never published from here");
  assert.equal(fake.calls("/api/skills/uploads", "POST")[0].body.note, "first cut");
  assert.match(r.text, /waits for the owner/);
  assert.match(r.text, /next session/);
  assert.deepEqual(backups(), {});
});

test("update: one file replaced, one new, one removed; the others stay and the old bytes are kept", async () => {
  await installed();
  const r = await save({ files: list({ "references/guide.md": "guide two\n", "topics/new.md": "new\n" }), remove: ["old.md"] });
  assert.ok(!r.error, r.text);
  const want = { "SKILL.md": md(), "references/guide.md": "guide two\n", "topics/new.md": "new\n" };
  assert.deepEqual(here(), want);
  assert.deepEqual(waiting(), want);
  assert.deepEqual(Object.values(backups()).sort(), ["guide one\n", "old\n"]);
  assert.ok(r.text.includes(path.join(configDir(box.env), "skill-backups")), r.text);
});

test("a folder that is behind and unchanged is brought up to date first", async () => {
  await installed();
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(!r.error, r.text);
  assert.match(r.text, /version v2 was brought to this computer/);
  assert.deepEqual(waiting(), { ...V1, "references/guide.md": "guide two\n", "topics/new.md": "new\n" });
});

test("only in the library: it is installed first, so the version sent keeps every other file", async () => {
  publishV(1, V1);
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(!r.error, r.text);
  assert.match(r.text, /version v1 was brought to this computer/);
  assert.deepEqual(waiting(), { ...V1, "topics/new.md": "new\n" });
});

test("a second save while the first one waits is sent too; a file of the person's stays here and is named", async () => {
  await installed();
  assert.ok(!(await save({ files: list({ "topics/a.md": "a\n" }) })).error);
  writeFileSync(path.join(folder, "mine.txt"), "SECRET\n");
  const r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.ok(!r.error, r.text);
  assert.deepEqual(Object.keys(waiting()).sort(), [...Object.keys(V1), "topics/a.md", "topics/b.md"].sort(), "what the library has and what Claude wrote, never the person's own file");
  assert.equal(here()["mine.txt"], "SECRET\n");
  assert.match(r.text, /Not sent, because the skill does not have them: mine\.txt\./);
  assert.match(r.text, /phd skills sync field-notes --add/);
});

test("a file that waits for the owner is not left out by the next save: the newest version holds everything Claude wrote", async () => {
  await installed();
  for (const f of ["a", "b", "c"]) assert.ok(!(await save({ files: list({ [`topics/${f}.md`]: `${f}\n` }) })).error);
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "a\n", "topics/b.md": "b\n", "topics/c.md": "c\n" });
  const r = await save({ files: list({ "topics/a.md": "a, better\n" }) });
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "a, better\n", "topics/b.md": "b\n", "topics/c.md": "c\n" });
  assert.doesNotMatch(r.text, /Another version waits/, "the earlier versions are this computer's own");
  assert.deepEqual(here(), waiting(), "the folder is exactly the version that waits");
});

test("a file that only waits is removed again: the next version is without it and keeps the others", async () => {
  await installed();
  await save({ files: list({ "topics/a.md": "a\n", "topics/b.md": "b\n" }) });
  const r = await save({ remove: ["topics/a.md"] });
  assert.ok(!r.error, r.text);
  assert.match(r.text, /Sent to the library as v3/);
  assert.deepEqual(waiting(), { ...V1, "topics/b.md": "b\n" });
});

test("a version the owner turned down does not come back with the next save", async () => {
  await installed();
  await save({ files: list({ "topics/a.md": "a\n" }) });
  fake.reject(NAME);
  const r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.deepEqual(waiting(), { ...V1, "topics/b.md": "b\n" });
  assert.match(r.text, /Not sent, because the skill does not have them: topics\/a\.md/);
});

test("the last file of a subfolder is removed: the empty subfolder goes too, one with a file of the person's stays", async () => {
  await installed();
  await save({ files: list({ "topics/deep/a.md": "a\n", "more/b.md": "b\n" }) });
  writeFileSync(path.join(folder, "more", "mine.txt"), "mine\n");
  const r = await save({ remove: ["topics/deep/a.md", "more/b.md"] });
  assert.ok(!r.error, r.text);
  assert.ok(!existsSync(path.join(folder, "topics")));
  assert.equal(readFileSync(path.join(folder, "more", "mine.txt"), "utf8"), "mine\n");
});

test("a removal that waits for the owner is not undone by the next save", async () => {
  await installed();
  assert.ok(!(await save({ remove: ["old.md"] })).error);
  const { "old.md": _, ...left } = V1;
  assert.deepEqual(waiting(), left);
  const r = await save({ files: list({ "references/guide.md": "guide two\n" }) });
  assert.ok(!r.error, r.text);
  assert.deepEqual(waiting(), { ...left, "references/guide.md": "guide two\n" });
  assert.ok(!("old.md" in here()));
});

test("the owner turned a removal down: the next save asks about the file instead of leaving it out again (#card1437)", async () => {
  await installed();
  assert.ok(!(await save({ remove: ["old.md"] })).error);
  fake.reject(NAME);
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(r.error, r.text);
  assert.match(r.text, /missing here: old\.md\. Nothing was written/);
});

test("a file the person deleted is not put back without a word: nothing is written", async () => {
  await installed();
  rmSync(path.join(folder, "old.md"));
  const r = await save({ files: list({ "references/guide.md": "guide two\n" }) });
  assert.ok(r.error);
  assert.match(r.text, /missing here: old\.md\. Nothing was written/);
  assert.equal(here()["references/guide.md"], "guide one\n");
});

test("deleted by the person beside an edit and a file of their own: the file neither comes back nor leaves the skill unsaid", async () => {
  await installed();
  writeFileSync(path.join(folder, "SKILL.md"), md("# Mine"));
  writeFileSync(path.join(folder, "mine.txt"), "SECRET\n");
  rmSync(path.join(folder, "old.md"));
  const before = here();
  for (const call of [{ files: list({ "topics/new.md": "new\n" }) }, { remove: ["references/guide.md"] }]) {
    const r = await save(call);
    assert.ok(r.error, r.text);
    assert.match(r.text, /missing here: old\.md\. Nothing was written/);
    assert.deepEqual(here(), before);
    assert.equal(fake.pending.has(NAME), false, "nothing was sent");
  }
});

test("a removal that waits for the owner stays one beside a file of the person's own", async () => {
  await installed();
  writeFileSync(path.join(folder, "mine.txt"), "SECRET\n");
  assert.ok(!(await save({ files: list({ "references/guide.md": "guide two\n" }), remove: ["old.md"] })).error);
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(!r.error, r.text);
  assert.deepEqual(waiting(), { "SKILL.md": md(), "references/guide.md": "guide two\n", "topics/new.md": "new\n" });
  assert.ok(!("old.md" in here()), "old.md is not back");
});

test("a file the person deleted does not come back with the library's newer version", async () => {
  await installed();
  rmSync(path.join(folder, "old.md"));
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(r.error, r.text);
  assert.match(r.text, /missing here: old\.md\. Nothing was written/);
  assert.ok(!("old.md" in here()));
});

test("saved three times in a row: your own earlier versions are not another version, somebody else's is", async () => {
  await installed();
  for (const n of [1, 2, 3, 4]) {
    const r = await save({ files: list({ "references/guide.md": `guide ${n}\n` }) });
    assert.ok(!r.error, r.text);
    assert.match(r.text, new RegExp(`Sent to the library as v${n + 1}\\.`));
    assert.doesNotMatch(r.text, /[Aa]nother version/);
  }
  fake.arrive(NAME, { seq: 6, label: "v6", files: { ...V1, "theirs.md": "from another computer\n" } });
  const r = await save({ files: list({ "references/guide.md": "guide five\n" }) });
  assert.match(r.text, /^Another version waits there too: v6$/m);
});

test("a version whose answer was lost on the way back is your own as well, once these files were sent again", async () => {
  await installed();
  fake.cutNext.push({ match: /^POST .*\/commit$/, times: 1 });
  assert.match((await save({ files: list({ "references/guide.md": "guide two\n" }) })).text, /NOT sent to the library: .*did not arrive/);
  assert.match((await save({ files: list({ "references/guide.md": "guide two\n" }) })).text, /sent before as v2\. That version waits/);
  assert.doesNotMatch((await save({ files: list({ "references/guide.md": "guide three\n" }) })).text, /[Aa]nother version/);
});

test("a version whose answer was lost on the way back is your own with the very next save, and its file stays in (#card1437)", async () => {
  await installed();
  fake.cutNext.push({ match: /^POST .*\/commit$/, times: 1 });
  assert.match((await save({ files: list({ "topics/a.md": "a\n" }) })).text, /NOT sent to the library: .*did not arrive/);
  const r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.match(r.text, /Sent to the library as v3\./);
  assert.doesNotMatch(r.text, /[Aa]nother version/);
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "a\n", "topics/b.md": "b\n" });

  // the same for a removal: it waits, so the file is not asked about, and the next version is without it
  fake.cutNext.push({ match: /^POST .*\/commit$/, times: 1 });
  assert.match((await save({ remove: ["old.md"] })).text, /NOT sent to the library: .*did not arrive/);
  const next = await save({ files: list({ "topics/c.md": "c\n" }) });
  assert.match(next.text, /Sent to the library as v5\./);
  assert.match(next.text, /Left out, as in the version sent before: old\.md/);
  assert.doesNotMatch(next.text, /[Aa]nother version/);
  assert.deepEqual(Object.keys(waiting()).sort(), ["SKILL.md", "references/guide.md", "topics/a.md", "topics/b.md", "topics/c.md"]);
});

test("the last file of a subfolder is removed, and the empty folder goes with it", async () => {
  publishV(1, { ...V1, "topics/deep/one.md": "one\n" });
  assert.equal((await runCli(["skills", "sync", NAME], { env: box.env, cwd: box.root })).code, 0);
  mkdirSync(path.join(folder, "topics", "mine"));      // an empty folder of the person's own beside it
  const r = await save({ remove: ["references/guide.md", "topics/deep/one.md"] });
  assert.ok(!r.error, r.text);
  assert.deepEqual([existsSync(path.join(folder, "references")), existsSync(path.join(folder, "topics", "deep"))], [false, false]);
  assert.ok(existsSync(path.join(folder, "topics", "mine")));
});

test("a command that runs when the skill loads is refused", async () => {
  for (const body of ["Status: !`touch x`", "```!\nid\n```"]) {
    const r = await save({ files: list({ "SKILL.md": md(body) }) });
    assert.ok(r.error, body);
    assert.match(r.text, /runs when the skill loads/);
  }
  assert.ok(!existsSync(folder));
  assert.ok(!(await save({ files: list({ "SKILL.md": md("Use `assert!` and `vec![1]`. Run it!") }) })).error, "prose with an exclamation mark is fine");
});

test("the version arrived, but the note about it cannot be kept: still a success", async () => {
  await installed();
  const state = path.join(configDir(box.env), "state.json");
  rmSync(state, { force: true }); mkdirSync(path.join(state, "in-the-way"), { recursive: true });
  const r = await save({ files: list({ "topics/a.md": "a\n" }) });
  assert.ok(!r.error, r.text);
  assert.match(r.text, /Sent to the library/);
});

test("edited here and outdated: nothing is written, nothing is sent", async () => {
  await installed();
  writeFileSync(path.join(folder, "references/guide.md"), "mine\n");
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  const was = everything(folder);
  const r = await save({ files: list({ "topics/new.md": "new\n" }) });
  assert.ok(r.error);
  assert.match(r.text, /changed here, and the library has a newer version.*Nothing was written/);
  assert.deepEqual(everything(folder), was);
  assert.equal(fake.pending.size, 0);
});

test("a link is never written through: the skill folder, a folder in it, a file in it", async () => {
  const outside = path.join(box.root, "outside");
  writeTree(outside, V1);
  mkdirSync(root, { recursive: true });
  symlinkSync(outside, folder);
  let r = await save({ files: list({ "SKILL.md": md("# x") }) });
  assert.ok(r.error); assert.match(r.text, /symbolic link.*Nothing was written, and nothing was sent\. Choose another name, or the person puts a real folder there\./);
  rmSync(folder);
  writeTree(folder, { "SKILL.md": md() });
  symlinkSync(outside, path.join(folder, "docs"));
  symlinkSync(path.join(outside, "old.md"), path.join(folder, "old.md"));
  for (const p of ["docs/a.md", "old.md"]) {
    r = await save({ files: list({ [p]: "x" }) });
    assert.ok(r.error, p); assert.match(r.text, /symbolic link.*Choose another path, or the person moves it away\./);
  }
  assert.deepEqual(everything(outside), V1);
  assert.equal(fake.pending.size, 0);
});

test("what runs things on the computer is refused, and the answer says who may add it", async () => {
  for (const p of ["hooks/hooks.json", "Hooks/run.sh", ".claude-plugin/plugin.json", ".mcp.json"]) {
    const r = await save({ files: list({ ...V1, [p]: "{}" }) });
    assert.ok(r.error, p); assert.match(r.text, /the person adds it by hand/);
  }
  for (const more of ["allowed-tools: Bash\n", "hooks:\n  Stop: x\n", "\"hooks\": x\n", "Allowed-Tools : Bash\n"]) {
    const r = await save({ files: list({ "SKILL.md": md("# x", more) }) });
    assert.ok(r.error, more); assert.match(r.text, /the person adds it by hand/);
  }
  assert.ok(!existsSync(folder));
});

test("one wrong file or argument: nothing is written at all", async () => {
  const bad = [
    { files: list({ ...V1, "../out.md": "x" }) }, { files: list({ ...V1, [SKILL_MARKER_FILE]: "{}" }) },
    { files: list({ ...V1, "a.md": "a\0b" }) }, { files: list({ ...V1, "a.md": "x".repeat(2_000_001) }) },
    { files: list({ ...V1, "skill.md": "x" }) }, { files: list({ "a.md": "no guide" }) },
    { files: list({ "SKILL.md": "no front matter" }) }, { files: list(V1), remove: ["none.md"] },
    { files: list(V1), delete: ["old.md"] }, { files: list(V1), name: "../x" }, {},
  ];
  for (const args of bad) assert.ok((await save(args)).error, JSON.stringify(args).slice(0, 200));
  assert.ok(!existsSync(folder));
  assert.equal(fake.pending.size, 0);
});

test("a skill phd setup installed, and one of another dashboard, are left alone", async () => {
  await installed();
  const file = path.join(folder, SKILL_MARKER_FILE), marker = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...marker, library: "https://other.example" }));
  assert.match((await save({ files: list({ "a.md": "a" }) })).text, /another dashboard\. Nothing was written, and nothing was sent\. The person runs `phd skills sync field-notes` in a terminal: it says what to do\./);
  writeFileSync(file, "{ not json");
  assert.match((await save({ files: list({ "a.md": "a" }) })).text, /is damaged.*Nothing was written, and nothing was sent\. The person runs `phd skills sync field-notes` in a terminal: it says what to do\./);
  writeFileSync(path.join(folder, ".phd-bundled"), "");
  assert.match((await save({ files: list({ "a.md": "a" }) })).text, /phd setup installed this skill/);
  assert.deepEqual(readdirSync(folder).includes("a.md"), false);
});

test("offline or signed out: written here, and the answer says it was not sent and what sends it", async () => {
  saveConfig({ url: "http://127.0.0.1:9" }, box.env);
  let r = await save({ files: list(V1) });
  assert.ok(!r.error, r.text);
  assert.deepEqual(here(), V1);
  assert.match(r.text, /NOT sent.*phd skills sync field-notes/);
  saveConfig({ token: null }, box.env);
  r = await save({ files: list({ "SKILL.md": md("# two") }) });
  assert.match(r.text, /NOT sent.*not signed in.*phd skills sync field-notes/);
  assert.deepEqual(here(), { ...V1, "SKILL.md": md("# two") });
});

test("the dashboard refuses: its reasons come back, and the files stay here", async () => {
  fake.failNext.push({ match: /\/api\/skills\/uploads/, status: 422, body: { error: "This skill was refused.", reasons: ["Too many files."] }, times: 1 });
  const r = await save({ files: list(V1) });
  assert.ok(r.error);
  assert.match(r.text, /NOT sent[\s\S]*This skill was refused\.[\s\S]*Too many files\./);
  assert.deepEqual(here(), V1);
});

test("a folder of the person's own that was never sent: Claude's save sends nothing of it, and the command it names sends the whole folder once", async () => {
  writeTree(folder, { "SKILL.md": md("# By hand"), "diary.md": "a private line\n" });
  let r = await save({ files: list({ "topics/a.md": "from Claude\n" }) });
  assert.ok(!r.error, r.text);
  assert.ok(!fake.pending.has(NAME) && fake.calls("/api/skills/uploads", "POST").length === 0, "nothing was sent");
  assert.match(r.text, /NOT sent to the library: this folder was never sent, and it holds files this tool did not write: SKILL\.md, diary\.md\./);
  assert.match(r.text, /sends the whole folder once with `phd skills sync field-notes`/);

  // what the answer named goes, at once. A file that came later is asked about first, and the ones before it are not forgotten
  writeTree(folder, { "later.md": "nobody named this one\n" });
  const run = () => runCli(["skills", "sync", NAME], { env: box.env, cwd: box.root });
  let c = await run();
  assert.equal(c.code, 1);
  assert.match(c.stdout, /nothing was sent: 1 file here is not part of the skill/);
  assert.match(c.stdout, /not part of it: later\.md/);
  assert.ok(!fake.pending.has(NAME));
  c = await run();
  assert.equal(c.code, 0, c.stdout);
  assert.deepEqual(waiting(), here(), "the whole folder, after the person has seen each name");

  // from now on the tool sends its own files, and names the person's
  writeTree(folder, { "diary-2.md": "private too\n" });
  r = await save({ files: list({ "topics/b.md": "from Claude\n" }) });
  assert.match(r.text, /Sent to the library as v2\./);
  assert.match(r.text, /Not sent, because the skill does not have them: diary-2\.md\./);
  assert.ok(!("diary-2.md" in waiting()) && waiting()["topics/b.md"] && waiting()["diary.md"]);
});

test("the first version still waits: a file the person added since is named and stays here (#card1559)", async () => {
  await save({ files: list(V1) });
  writeTree(folder, { "mine.txt": "private\n" });
  const r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.match(r.text, /Sent to the library as v2\./);
  assert.match(r.text, /Not sent, because the skill does not have them: mine\.txt\./);
  assert.deepEqual(waiting(), { ...V1, "topics/b.md": "b\n" });
});

test("the first version was turned down: the next save is sent, for the folder was sent before, and a file the person added since is named (#card1559)", async () => {
  await save({ files: list(V1) });
  fake.reject(NAME);
  writeTree(folder, { "mine.txt": "private\n" });
  let r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.match(r.text, /Sent to the library as v2\./);
  assert.match(r.text, /Not sent, because the skill does not have them: mine\.txt\./);
  assert.deepEqual(waiting(), { ...V1, "topics/b.md": "b\n" });

  // the same when the person sent the whole folder: what they sent then is what somebody agreed to
  rmSync(folder, { recursive: true }); fake.reject(NAME);
  writeTree(folder, { ...V1, "diary.md": "sent by the person\n" });
  assert.equal((await runCli(["skills", "push", folder], { env: box.env, cwd: box.root })).code, 0);
  fake.reject(NAME);
  writeTree(folder, { "mine.txt": "private\n" });
  r = await save({ files: list({ "topics/c.md": "c\n" }) });
  assert.deepEqual(waiting(), { ...V1, "diary.md": "sent by the person\n", "topics/c.md": "c\n" }, r.text);
});

const BIG = "x y ".repeat(75_000);          // more than 256 KB: a small install leaves it in the cloud
async function small() {
  publishV(1, { ...V1, "data/big.txt": BIG });
  assert.equal((await runCli(["skills", "install", NAME, "--lite"], { env: box.env, cwd: box.root })).code, 0);
}

test("a small install: the person's file at the place of one in the cloud is not sent with another one; Claude's own text there replaces it, and that is said (#card1559, #card1561)", async () => {
  await small();
  writeTree(folder, { "data/big.txt": "the person's small note\n" });
  let r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.equal(waiting()["data/big.txt"], BIG, "the skill keeps its own");
  assert.match(r.text, /^Not sent: data\/big\.txt\. The skill has another file of that name, which this small install left in the cloud\. Only the person decides to send theirs in its place: `phd skills sync field-notes --add`$/m);
  assert.doesNotMatch(r.text, /the skill does not have/);

  rmSync(path.join(folder, "data"), { recursive: true });
  r = await save({ files: list({ "data/big.txt": "a short new text\n" }) });
  assert.equal(waiting()["data/big.txt"], "a short new text\n");
  assert.match(r.text, /In place of the library's own file, which this small install left in the cloud: data\/big\.txt\. The old one stays in the skill's history\./);
});

test("not signed in: the command the answer names sends what the answer names, and nothing else (#card1559)", async () => {
  await installed();
  writeTree(folder, { "references/guide.md": "changed by hand\n", "mine.txt": "private\n" });
  saveConfig({ url: fake.url, token: null, deviceId: DEVICE, deviceName: "desk" }, box.env);
  let r = await save({ files: list({ "topics/b.md": "b\n" }) });
  r = await save({ files: list({ "topics/c.md": "c\n" }) });
  assert.match(r.text, /NOT sent to the library: .*not signed in/);
  assert.match(r.text, /That command also sends what was here before this call: references\/guide\.md/);
  const command = /`phd skills ([^`]+)`/.exec(r.text)[1].split(" ");
  assert.deepEqual(command, ["sync", NAME, "--add"]);

  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  const c = await runCli(["skills", ...command], { env: box.env, cwd: box.root });
  assert.equal(c.code, 0, c.stdout);
  assert.deepEqual(waiting(), { ...V1, "references/guide.md": "changed by hand\n", "topics/b.md": "b\n", "topics/c.md": "c\n" }, "both files Claude wrote, and the change that was named");
  assert.match(c.stdout, /only here, not part of the skill: mine\.txt/);
});

test("not signed in, and a file is removed: the answer names every file that its command takes out of the skill (#card1559)", async () => {
  await installed();
  rmSync(path.join(folder, "references"), { recursive: true });
  saveConfig({ url: fake.url, token: null, deviceId: DEVICE, deviceName: "desk" }, box.env);
  const r = await save({ remove: ["old.md"] });
  assert.match(r.text, /`phd skills sync field-notes --delete`/);
  assert.match(r.text, /It also takes out of the skill what is missing here: references\/guide\.md/);
});

test("two saves without a connection: the command of the second answer sends what both wrote, beside a file of the person's own (#card1561)", async () => {
  const signedIn = (yes) => saveConfig({ url: fake.url, token: yes ? TEST_TOKEN : null, deviceId: DEVICE, deviceName: "desk" }, box.env);
  /** Save each of these signed out, then run the command of the last answer. */
  const later = async (...calls) => {
    signedIn(false);
    let r;
    for (const call of calls) r = await save(call);
    signedIn(true);
    const command = /`phd skills ([^`]+)`/.exec(r.text)[1];
    return { command, text: r.text, ran: await runCli(["skills", ...command.split(" ")], { env: box.env, cwd: box.root }) };
  };
  const again = async () => { rmSync(folder, { recursive: true, force: true }); fake.pending.clear(); fake.history.clear(); await installed(); writeTree(folder, { "mine.txt": "private\n" }); };

  await again();
  let r = await later({ files: list({ "topics/a.md": "a\n" }) }, { files: list({ "references/guide.md": "two\n" }) });
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "a\n", "references/guide.md": "two\n" }, r.text + r.ran.stdout);
  assert.match(r.ran.stdout, /only here, not part of the skill: mine\.txt/);

  await again();
  r = await later({ files: list({ "topics/a.md": "a\n" }) }, { files: list({ "topics/a.md": "better\n" }) });
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "better\n" }, r.text + r.ran.stdout);

  // a file the first call removed: the answer says what its command does with it, and which one takes it out
  await again();
  r = await later({ remove: ["old.md"] }, { files: list({ "references/guide.md": "two\n" }) });
  assert.match(r.text, /^It puts back what is missing here: old\.md\. `phd skills sync field-notes --add --delete` takes that out of the skill instead\.$/m);
  assert.match(r.ran.stdout, /put back, missing here: old\.md/);

  // with nothing of Claude's to send, an --add would send the person's file: the command stops there, and the answer says so
  await again();
  r = await later({ remove: ["old.md"] });
  assert.equal(r.command, "sync field-notes --delete");
  assert.match(r.text, /^It stops first, and the person decides about files the skill does not have: mine\.txt$/m);
  assert.match(r.ran.stdout, /not part of it: mine\.txt/);
  assert.match(r.ran.stdout, /send it too: phd skills sync field-notes --add --delete/, "with the --delete that was typed: without it the file comes back");
});

test("a half-written file that a killed save left is gone after the next save, with its empty folder (#card1559)", async () => {
  await installed();
  writeTree(folder, { "topics/.phd-save-0123456789ab.tmp": "half a file\n" });
  const r = await save({ files: list({ "SKILL.md": md("# Edited") }) });
  assert.ok(!r.error, r.text);
  assert.ok(!existsSync(path.join(folder, "topics")));
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Edited") });
});

test("Claude removes one file: a file the library renamed in capital letters neither leaves the skill nor this folder (#card1560)", async () => {
  publishV(1, { "SKILL.md": md(), "docs/Readme.md": "read me\n", "old.md": "old\n" });
  assert.equal((await runCli(["skills", "sync", NAME], { env: box.env, cwd: box.root })).code, 0);
  publishV(2, { "SKILL.md": md("# Second"), "docs/README.md": "read me\n", "old.md": "old\n" });
  const r = await save({ remove: ["old.md"] });
  assert.ok(!r.error, r.text);
  assert.deepEqual(waiting(), { "SKILL.md": md("# Second"), "docs/README.md": "read me\n" });
  assert.deepEqual(here(), waiting());
});

test("Claude's removal that waits is not undone by a sync in which nobody changed anything (#card1560)", async () => {
  await installed();
  await save({ files: list({ "references/guide.md": "guide two\n" }), remove: ["old.md"] });
  const c = await runCli(["skills", "sync", NAME], { env: box.env, cwd: box.root });
  assert.match(c.stdout, /sent already v2\. It waits for the owner/);
  assert.equal(fake.pending.get(NAME).seq, 2);
  assert.ok(!("old.md" in here()));
  const r = await save({ files: list({ "topics/b.md": "b\n" }) });
  assert.ok(!("old.md" in waiting()));
  assert.match(r.text, /Left out, as in the version sent before: old\.md/, "said each time: the version that will be published is without it");
});

test("a text is written back to what is published while the changed one waits: the answer names the version that still waits, and what a later one takes back (#card1560)", async () => {
  await installed();
  await save({ files: list({ "references/guide.md": "guide two\n" }) });
  let r = await save({ files: list({ "references/guide.md": "guide one\n" }) });
  assert.match(r.text, /nothing was sent\.\nv2, sent from this computer before, still waits for the owner, and it is different: references\/guide\.md\. If it should not be published, the owner presses Reject on the Skills page\./);
  r = await save({ files: list({ "SKILL.md": md("# Edited") }) });
  assert.match(r.text, /Sent to the library as v3\./);
  assert.match(r.text, /^No longer as in v2: references\/guide\.md$/m);
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Edited") });
});

test("a file whose change waits is missing here: the next save carries the change along and says that once, and nothing of a full install is \"in the cloud\" (#card1561)", async () => {
  await installed();
  await save({ files: list({ "references/guide.md": "guide two\n" }) });
  rmSync(path.join(folder, "references"), { recursive: true });
  const r = await save({ files: list({ "SKILL.md": md("# Edited") }) });
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Edited"), "references/guide.md": "guide two\n" });
  assert.match(r.text, /^Not on this computer, and still in the version sent: references\/guide\.md$/m);
  assert.doesNotMatch(r.text, /in the cloud|Also sent/);
});

test("a refused save says what was brought here before it stopped, and that nothing else happened (#card1561)", async () => {
  await installed();
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  let r = await save({ files: list({ "SKILL.md": "no front matter" }) });
  assert.ok(r.error);
  assert.match(r.text, /^First, the library's version v2 was brought to this computer\.\nThen this save stopped\.\nSKILL\.md would not be accepted\./);
  assert.match(r.text, /Nothing else was written, and nothing was sent\./);
  assert.equal(here()["references/guide.md"], "guide two\n");

  rmSync(folder, { recursive: true });
  r = await save({ remove: ["none.md"] });
  assert.ok(r.error);
  assert.match(r.text, /^First, the library's version v2 was brought to this computer\./);
  assert.match(r.text, /"none\.md" is not in this skill on this computer, so it cannot be removed\. Nothing else was written/);
});

test("the dashboard answers with a fault at the first question: the answer says that nothing was written, and what to do (#card1561)", async () => {
  await installed();
  fake.failNext.push({ match: new RegExp(`GET /api/skills/${NAME}/manifest`), status: 500, body: { error: "Internal error" }, times: 5 });
  const r = await save({ files: list({ "references/guide.md": "new words\n" }) });
  fake.failNext.length = 0;
  assert.ok(r.error);
  assert.match(r.text, /The dashboard could not answer \(Internal error\)\. Nothing was written, and nothing was sent\. Try again in a moment/);
  assert.deepEqual(here(), V1);
});

test("sent is what the dashboard confirms, and what it will point out to the owner is in the answer (#card1561)", async () => {
  await installed();
  fake.failNext.push({ match: /POST .*\/commit/, status: 200, body: {}, times: 1 });
  let r = await save({ files: list({ "references/guide.md": "two\n" }) });
  assert.ok(r.error);
  assert.match(r.text, /NOT sent to the library\. `phd skills sync field-notes` in a terminal sends it later\. Reason: the dashboard did not confirm the new version/);
  assert.doesNotMatch(r.text, /Sent to the library/);
  fake.pushFlags = ["noindex"];
  try { r = await save({ files: list({ "references/guide.md": "two\n" }) }); } finally { fake.pushFlags = []; }
  assert.match(r.text, /Sent to the library as v2\./);
  assert.match(r.text, /The dashboard points out to the owner: it is large and has no index\.md \(noindex\)/);
});
