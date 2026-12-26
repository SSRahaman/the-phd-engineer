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
  assert.ok(r.error); assert.match(r.text, /symbolic link/);
  rmSync(folder);
  writeTree(folder, { "SKILL.md": md() });
  symlinkSync(outside, path.join(folder, "docs"));
  symlinkSync(path.join(outside, "old.md"), path.join(folder, "old.md"));
  for (const p of ["docs/a.md", "old.md"]) {
    r = await save({ files: list({ [p]: "x" }) });
    assert.ok(r.error, p); assert.match(r.text, /symbolic link/);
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
  assert.match((await save({ files: list({ "a.md": "a" }) })).text, /another dashboard/);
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
