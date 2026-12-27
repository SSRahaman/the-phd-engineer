/**
 * `phd skills sync <name>` — one skill, the same on this machine and in the library, whichever side
 * is newer.
 *
 * Run as a person runs it, over real HTTP against the fake dashboard, whose versions wait, get
 * published, rejected and passed over as in the real library. What is proven:
 *
 *  - the DIRECTION is right in every situation of the table at the top of lib/skillsSync.mjs;
 *  - NOTHING IS LOST: when both sides changed, or nobody can tell, not one file and not one version
 *    moves, and the person is told what differs and both ways on;
 *  - what a person did not say is not assumed: a file of their own stays private, a missing file is
 *    not taken out of the skill;
 *  - `--check` says all of it and does none of it.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { createApi } from "../lib/api.mjs";
import { SKILL_MARKER_FILE } from "../lib/skillPaths.mjs";
import { syncSkill } from "../lib/skillsSync.mjs";
import { updateState } from "../lib/state.mjs";
import { cleanup, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

const DEVICE = "dev_dddddddddddddddddddddddd";
const md = (text = "# Notes", name = "field-notes") => `---\nname: ${name}\ndescription: Notes from the field.\n---\n${text}\n`;
const V1 = { "SKILL.md": md(), "references/guide.md": "guide one\n", "old.md": "old\n" };
const V2 = { "SKILL.md": md("# Notes, second"), "references/guide.md": "guide two\n", "scripts/run.sh": "echo two\n" };

let fake, box, root, folder;
const sync = (...args) => runCli(["skills", "sync", ...args], { env: box.env, cwd: box.root });
const at = (...p) => path.join(folder, ...p);
const put = (files, dir = folder) => writeTree(dir, files);
const marker = (dir = folder) => JSON.parse(readFileSync(path.join(dir, SKILL_MARKER_FILE), "utf8"));
const uploads = () => fake.calls("/api/skills/uploads", "POST");
const puts = () => fake.requests.filter((q) => q.method === "PUT" && q.path.includes("/blobs/"));
const downloads = () => fake.requests.filter((q) => q.path.endsWith("/file"));
/** Every file of a folder with its bytes, marker included: what "nothing was touched" is measured with. */
const everything = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [path.relative(dir, f), readFileSync(f, "utf8")]));
const waiting = () => Object.fromEntries(Object.entries(fake.pending.get("field-notes")?.files ?? {}).map(([p, b]) => [p, b.toString("utf8")]));
const publishV = (seq, files) => { fake.arrive("field-notes", { seq, label: `v${seq}`, files: { ...files } }); fake.publish("field-notes"); };
async function installed(files = V1) {
  publishV(1, files);
  assert.equal((await sync("field-notes")).code, 0);
  assert.equal(marker().seq, 1);
  fake.reset();
}

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.skills.clear(); fake.pending.clear(); fake.history.clear(); fake.uploads.clear();
  fake.partBytes = 8_000_000; fake.pushPublishes = false; fake.pushFlags = [];
  fake.devices.set(DEVICE, { id: DEVICE, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  root = path.join(box.root, "claude", "skills");
  box.env.CLAUDE_CONFIG_DIR = path.join(box.root, "claude");
  folder = path.join(root, "field-notes");
});

test("a skill that is only here is sent whole; said again, nothing is sent; once published, the folder is recorded without a download", async () => {
  put({ ...V1, ".DS_Store": "x" });
  let r = await sync("field-notes", "--note", "first cut");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /field-notes\s+sent v1\s+3 files/);
  assert.match(r.stdout, /left out: \.DS_Store \(system file\)/);
  assert.match(r.stdout, /The owner opens Skills on the dashboard and publishes it there/);
  assert.deepEqual(waiting(), V1);
  assert.equal(uploads()[0].body.note, "first cut");
  assert.ok(!existsSync(at(SKILL_MARKER_FILE)), "a waiting version is not what this folder was installed from");

  fake.reset();
  r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /sent already v1\. It waits for the owner/);
  assert.equal(uploads().length + puts().length, 0);

  fake.publish("field-notes"); fake.reset();
  r = await sync("field-notes");
  assert.match(r.stdout, /the same here and in the library v1/);
  assert.equal(r.code, 0);
  assert.equal(marker().seq, 1);
  assert.equal(downloads().length + uploads().length, 0);
  assert.deepEqual(fake.installs.get(DEVICE).map((i) => [i.name, i.seq, i.scope]), [["field-notes", 1, "user"]], "the dashboard hears what this machine holds");
});

test("an edit here becomes a new version: only the changed file travels, the marker waits for the owner, and editing goes on meanwhile", async () => {
  await installed();
  put({ "SKILL.md": md("# Notes, better") });
  let r = await sync("field-notes");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /sent v2\s+1 changed\s+1 file sent/);
  assert.match(r.stdout, /changed: SKILL\.md/);
  assert.equal(puts().length, 1);
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Notes, better") });
  assert.equal(marker().seq, 1, "until it is published, an update must still know these files as edited");

  put({ "SKILL.md": md("# Notes, better still") });                         // the work goes on while v2 waits
  r = await sync("field-notes");
  assert.match(r.stdout, /sent v3/);
  assert.doesNotMatch(r.stdout, /somewhere else/, "v2 was this folder's own request");

  put({ "references/guide.md": "guide, after sending\n" });                  // and after v3 was sent
  fake.publish("field-notes");
  r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /sent v4\s+1 changed/);
  assert.match(r.stdout, /changed: references\/guide\.md/);
  assert.equal(marker().seq, 3, "what was sent from here and published is what the folder comes from now");
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Notes, better still"), "references/guide.md": "guide, after sending\n" });
});

test("a folder phd never installed, sent once and edited since: its own version was published, so the edit is simply sent", async () => {
  put(V1);
  assert.equal((await runCli(["skills", "push", folder], { env: box.env, cwd: box.root })).code, 0);
  fake.publish("field-notes");
  put({ "SKILL.md": md("# Notes, more") });
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v2\s+1 changed/);
});

test("the library moved and nothing changed here: the new version comes, a dropped file goes, a private file stays", async () => {
  await installed();
  put({ "private.txt": "mine\n" });
  publishV(2, V2);
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /v1 → v2/);
  assert.deepEqual({ ...everything(folder), [SKILL_MARKER_FILE]: null }, { ...V2, "private.txt": "mine\n", [SKILL_MARKER_FILE]: null });
  assert.equal(uploads().length, 0);
  assert.equal((await runCli(["skills", "status"], { env: box.env, cwd: box.root })).code, 0);
});

test("a version that only DROPS a file reaches an untouched copy, installed by phd or not: the file is not taken for one of the person's own", async () => {
  const { "old.md": _gone, ...rest } = V1;
  await installed();
  put({ "private.txt": "mine\n" });
  publishV(2, rest);
  let r = await sync("field-notes");
  assert.match(r.stdout, /v1 → v2/);
  assert.ok(!existsSync(at("old.md")));
  assert.equal(readFileSync(at("private.txt"), "utf8"), "mine\n");
  assert.equal(marker().seq, 2);

  rmSync(folder, { recursive: true });
  put(V1);                                                                   // the same copy without a marker
  r = await sync("field-notes");
  assert.match(r.stdout, /v1 → v2/);
  assert.ok(!existsSync(at("old.md")));
});

test("no folder here: installed; on neither side: said, and exit 1", async () => {
  publishV(1, V1);
  let r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /field-notes\s+installed v1/);
  assert.deepEqual(Object.keys(everything(folder)).sort(), [...Object.keys(V1), SKILL_MARKER_FILE].sort());
  r = await sync("nobody-has-this");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /neither in .*skills nor published in the library/);
});

test("changed here AND in the library: nothing moves on either side; both lists and both ways on are printed", async () => {
  await installed();
  put({ "SKILL.md": md("# Mine") });
  publishV(2, V2);
  const before = everything(folder);
  const r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /changed here AND in the library since v1, so nothing was touched/);
  assert.match(r.stdout, /changed here: SKILL\.md/);
  assert.match(r.stdout, /changed in v2: SKILL\.md, references\/guide\.md/);
  assert.match(r.stdout, /new in v2: scripts\/run\.sh/);
  assert.match(r.stdout, /gone in v2: old\.md/);
  assert.match(r.stdout, new RegExp(`phd skills push ${folder.replaceAll("/", "\\/")}`));
  assert.match(r.stdout, /phd skills update field-notes --force/);
  assert.deepEqual(everything(folder), before);
  assert.equal(uploads().length + downloads().length, 0);
});

test("the same change on both sides is not a conflict", async () => {
  await installed();
  put({ "SKILL.md": V2["SKILL.md"] });
  publishV(2, V2);
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.equal(marker().seq, 2);
  assert.equal(downloads().length, 2, "SKILL.md is here already");
});

test("a folder phd did not install that differs from the library: nobody can tell which is newer, so nothing moves", async () => {
  publishV(1, V1);
  put({ ...V1, "SKILL.md": md("# Mine"), "mine.md": "mine\n" });
  rmSync(at("old.md"));
  const before = everything(folder);
  const r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /cannot tell which one is newer/);
  assert.match(r.stdout, /different: SKILL\.md/);
  assert.match(r.stdout, /only here: mine\.md/);
  assert.match(r.stdout, /only in the library: old\.md/);
  assert.match(r.stdout, /phd skills install field-notes/);
  assert.deepEqual(everything(folder), before);
  assert.equal(uploads().length, 0);
});

test("an old copy phd never installed is recognised by its bytes and brought up to date; a request the owner passed over is not an old copy", async () => {
  publishV(1, V1); publishV(2, V2);
  put(V1);
  let r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /v1 → v2/);
  assert.ok(!existsSync(at("old.md")));

  // v3 was sent from here and never published: v4 took its place. These files are a change nobody accepted.
  put({ "SKILL.md": md("# Mine") });
  assert.match((await sync("field-notes")).stdout, /sent v3/);
  publishV(4, { ...V2, "references/guide.md": "guide four\n" });
  const before = everything(folder);
  r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /changed here AND in the library since v2/);
  assert.deepEqual(everything(folder), before);
});

test("a file added to an installed skill stays private until the person says so", async () => {
  await installed();
  put({ "new.md": "new\n" });
  let r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /the same here and in the library/);
  assert.match(r.stdout, /only here, not part of the skill: new\.md/);

  put({ "SKILL.md": md("See new.md") });
  rmSync(at("old.md"));
  const before = everything(folder);
  r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /nothing was sent: 1 file here is not part of the skill/);
  assert.match(r.stdout, /phd skills sync field-notes --add/);
  assert.equal(uploads().length, 0);
  assert.deepEqual(everything(folder), before, "a stop changes nothing, not even a missing file");

  r = await sync("field-notes", "--add");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v2\s+1 changed, 1 added/);
  assert.match(r.stdout, /put back, missing here: old\.md/);
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("See new.md"), "new.md": "new\n" });
});

test("the owner published what was sent from here: --add and --delete work at once, and the first run is not spent on the marker", async () => {
  await installed();
  put({ "SKILL.md": md("# Notes, better") });
  await sync("field-notes");
  fake.publish("field-notes"); fake.reset();                                 // v2 is this folder; its marker still says v1
  put({ "new.md": "new\n" });
  let r = await sync("field-notes", "--add", "--check");
  assert.match(r.stdout, /would be sent as a new version.*1 added/);
  assert.equal(marker().seq, 1, "--check writes nothing");
  r = await sync("field-notes", "--add");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v3\s+1 added/);
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Notes, better"), "new.md": "new\n" });
  assert.equal(marker().seq, 2);

  fake.publish("field-notes"); fake.reset();                                 // v3 is this folder; its marker says v2
  rmSync(at("old.md"));
  r = await sync("field-notes", "--delete");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v4\s+1 removed/);
  assert.deepEqual(waiting(), { "SKILL.md": md("# Notes, better"), "references/guide.md": "guide one\n", "new.md": "new\n" });
});

test("--add is said once: while that version waits, the next one keeps the file, an edit to it is sent, and a file of the person's still stops", async () => {
  await installed();
  put({ "new.md": "new\n" });
  await sync("field-notes", "--add");
  fake.reset();
  let r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /sent already v2\. It waits for the owner/);
  assert.equal(uploads().length, 0);

  put({ "SKILL.md": md("See new.md"), "new.md": "new, better\n" });
  r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v3\s+1 changed, 1 added/);
  assert.doesNotMatch(r.stdout, /somewhere else/);
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("See new.md"), "new.md": "new, better\n" });

  put({ "mine.txt": "SECRET\n" });
  r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /1 file here is not part of the skill: mine\.txt|only here, not part of the skill: mine\.txt/);
  assert.doesNotMatch(r.stdout, /new\.md, mine|mine\.txt, new/);
  put({ "SKILL.md": md("Once more") });
  fake.reset();
  r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /nothing was sent: 1 file here is not part of the skill/);
  assert.equal(uploads().length, 0);
});

test("an update taken back while it waited is not taken for the published version: nothing is sent that would undo it", async () => {
  await installed();
  put({ "SKILL.md": md("# Notes, better") });
  await sync("field-notes");
  put(V1);                                                                   // the old words again, by hand, before the owner decides
  fake.publish("field-notes"); fake.reset();
  const r = await sync("field-notes", "--add", "--delete");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /v1 → v2/);
  assert.equal(readFileSync(at("SKILL.md"), "utf8"), md("# Notes, better"));
  assert.equal(uploads().length, 0);
});

test("a file missing here is put back, and leaves the skill only with --delete", async () => {
  await installed();
  rmSync(at("old.md"));
  let r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /put back 1 missing file: old\.md/);
  assert.equal(readFileSync(at("old.md"), "utf8"), "old\n");
  assert.equal(uploads().length, 0);

  rmSync(at("old.md"));
  r = await sync("field-notes", "--delete");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /sent v2\s+1 removed/);
  assert.ok(!existsSync(at("old.md")));
  const { "old.md": _gone, ...rest } = V1;
  assert.deepEqual(waiting(), rest);

  rmSync(at("SKILL.md"));
  r = await sync("field-notes", "--delete");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /SKILL\.md cannot leave a skill: that file is what makes a folder one\s+Run this again without --delete: it puts the file back\./);
  assert.equal((await sync("field-notes")).code, 0);
  assert.equal(readFileSync(at("SKILL.md"), "utf8"), V1["SKILL.md"], "the guide itself is put back like any other file");
});

test("a lite install: an edit is sent with the large files the cloud holds, which are neither fetched nor lost", async () => {
  const big = "x".repeat(300_000);
  publishV(1, { ...V1, "data/big.txt": big });
  assert.equal((await runCli(["skills", "install", "field-notes", "--lite"], { env: box.env, cwd: box.root })).code, 0);
  assert.ok(!existsSync(at("data")));
  assert.match((await sync("field-notes")).stdout, /the same here and in the library/);
  put({ "SKILL.md": md("# Edited lite") });
  fake.reset();
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /sent v2\s+1 changed\s+1 file sent/);
  assert.equal(waiting()["data/big.txt"], big);
  assert.equal(downloads().length, 0);
  fake.publish("field-notes");
  assert.equal((await sync("field-notes")).code, 0);
  assert.deepEqual([marker().seq, marker().lite, "data/big.txt" in marker().files], [2, true, false]);
});

test("a link in the place of a library file or folder: refused both ways, with --delete too", async () => {
  await installed();
  rmSync(at("references"), { recursive: true });
  put({ "guide.md": "elsewhere\n" }, path.join(box.root, "elsewhere"));
  symlinkSync(path.join(box.root, "elsewhere"), at("references"));
  for (const more of [[], ["--delete"]]) {
    const r = await sync("field-notes", ...more);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /in the place of a library file/);
    assert.match(r.stdout, /references\/guide\.md/);
  }
  assert.equal(uploads().length, 0);
  assert.deepEqual(readdirSync(path.join(box.root, "elsewhere")), ["guide.md"]);
});

test("sent, and the answer got lost: the next run knows the version as this computer's own, --check too; a push that lost its answer is known as well (#card1437)", async () => {
  await installed();
  for (const [seq, send] of [[2, () => sync("field-notes")], [4, () => runCli(["skills", "push", folder], { env: box.env, cwd: box.root })]]) {
    put({ "old.md": `my text for v${seq}\n` });
    fake.cutNext.push({ match: /^POST .*\/commit$/, times: 1 });
    assert.equal((await send()).code, 1);
    put({ "old.md": `my text for v${seq + 1}\n` });
    for (const more of [["--check"], []]) {
      const r = await sync("field-notes", ...more);
      assert.equal(r.code, more.length, r.stdout + r.stderr);
      assert.doesNotMatch(r.stdout, /sent from somewhere else/);
    }
    assert.equal(fake.pending.get("field-notes").seq, seq + 1);
  }
});

/** The notes as agent 0.3.5 wrote them. It kept the version alone: no list of what it brought in or left out. */
const asBefore = () => updateState((st) => { for (const [k, n] of Object.entries(st.skillsSent)) st.skillsSent[k] = { library: n.library, name: n.name, digest: n.digest, label: n.label, seq: n.seq, at: n.at }; }, box.env);

test("a note that agent 0.3.5 wrote is still read: what waits is neither sent again, nor called the person's own, nor undone", async () => {
  await installed();
  put({ "references/guide.md": "mine\n", "new.md": "new\n" });
  assert.match((await sync("field-notes", "--add")).stdout, /sent v2/);
  asBefore();
  let r = await sync("field-notes");
  assert.match(r.stdout, /v2/);
  assert.doesNotMatch(r.stdout, /not part of the skill|sent v3|somewhere else/);
  rmSync(at("old.md"));
  assert.match((await sync("field-notes", "--delete")).stdout, /sent v3/);
  asBefore();
  r = await sync("field-notes");
  assert.equal(existsSync(at("old.md")), false, r.stdout);
  assert.equal(fake.pending.get("field-notes").seq, 3, "nothing new was sent");
  fake.publish("field-notes");
  assert.match((await sync("field-notes")).stdout, /the same here and in the library/);
  assert.deepEqual(here(), { "SKILL.md": V1["SKILL.md"], "new.md": "new\n", "references/guide.md": "mine\n" });
});

test("a removal that agent 0.3.5 sent: once the sync has looked at it, phd skills update leaves the file away too (#card1560)", async () => {
  await installed();
  rmSync(at("old.md")); await sync("field-notes", "--delete"); asBefore();
  assert.match((await sync("field-notes")).stdout, /sent already v2/);
  await runCli(["skills", "update", "field-notes"], { env: box.env, cwd: box.root });
  assert.equal(existsSync(at("old.md")), false);
});

test("a file that gets shorter while it is sent: nothing counts as sent, and the answer says what to do (#card1561)", async () => {
  await installed();
  put({ "old.md": "a long new text ".repeat(4000) });
  fake.slowPaths.set("/api/skills/uploads", 600); fake.reset();
  const run = sync("field-notes");
  try {
    while (!uploads().length) await new Promise((r) => setTimeout(r, 10));
    put({ "old.md": "short\n" });
  } finally { await run; fake.slowPaths.clear(); }
  const r = await run;
  assert.equal(r.code, 1);
  assert.match(r.stdout, /a file changed while it was being sent\s+Run this again when nothing is writing to that folder\./);
  assert.equal(fake.pending.size, 0);
  assert.match((await sync("field-notes")).stdout, /sent v2/);
  assert.equal(waiting()["old.md"], "short\n");
});

test("folders phd must not touch: each says why and what to do, and nothing is asked of the library", async () => {
  const cases = [
    ["a link", /is a symbolic link .*To send what it points at: phd skills push <the real folder>/, () => { put(V1, path.join(box.root, "real")); mkdirSync(root, { recursive: true }); symlinkSync(path.join(box.root, "real"), folder); }],
    ["a file", /a file with that name is in the way\s+Move it away, then run this again\./, () => { mkdirSync(root, { recursive: true }); writeFileSync(folder, "x"); }],
    ["phd setup's own", /phd setup installed this skill.*delete \.phd-bundled in its folder, then run this again/, () => put({ ...V1, ".phd-bundled": "Installed by phd setup." })],
    ["a damaged marker", /is damaged.*Delete that file and run this again/, () => put({ ...V1, [SKILL_MARKER_FILE]: "{ not json" })],
    ["another dashboard's", /installed from another dashboard\s+To use it with this dashboard, delete \.phd-skill\.json in its folder, then run this again\./, () => put({ ...V1, [SKILL_MARKER_FILE]: JSON.stringify({ library: "https://other.example", name: "field-notes", seq: 1, label: "v1", digest: "a".repeat(64), lite: false, files: {} }) })],
    ["one nobody may read", /cannot be read \(EACCES\)\s+Look at the permissions of that folder, then run this again\./, () => { put(V1); chmodSync(folder, 0o000); }],
  ];
  for (const [what, says, arrange] of cases) {
    rmSync(root, { recursive: true, force: true }); arrange(); fake.reset();
    const r = await sync("field-notes");
    if (what === "one nobody may read") chmodSync(folder, 0o755);
    assert.equal(r.code, 1, what);
    assert.match(r.stdout, says, what);
    assert.equal(fake.requests.filter((q) => q.path.startsWith("/api/skills/field-notes") || q.path.startsWith("/api/skills/uploads")).length, 0, what);
  }
});

test("a folder copied from an installed skill to start a new one is a new skill, whatever its old marker says", async () => {
  await installed();
  const copy = path.join(root, "field-notes-two");
  cpSync(folder, copy, { recursive: true });
  let r = await sync("field-notes-two");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /SKILL\.md would not be accepted, so nothing was sent/);
  assert.match(r.stdout, /name: field-notes.*"field-notes-two"/);
  assert.equal(uploads().length, 0, "what the library would refuse is refused before a byte travels");
  put({ "SKILL.md": md("# Two", "field-notes-two") }, copy);
  r = await sync("field-notes-two");
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /field-notes-two\s+sent v1/);
  fake.publish("field-notes-two");
  assert.equal((await sync("field-notes-two")).code, 0);
  assert.equal(marker(copy).name, "field-notes-two");
});

test("deleted in the library: the copy stays and is not sent behind the owner's back", async () => {
  await installed();
  fake.skills.get("field-notes").deleted = true;
  put({ "SKILL.md": md("# Mine") });
  let r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /not in the library any more\. Your copy \(v1\) stays where it is/);
  assert.equal(uploads().length, 0);
  // the dashboard keeps the name for 30 days, so "send it again" failed. The way on that works: the owner restores it (#card1561)
  assert.match(r.stdout, /bring it back:\s+within 30 days the owner opens Skills on the dashboard, then Deleted, and presses Restore\. Then run this again\./);
  assert.match(r.stdout, /after that:\s+phd skills push \S+field-notes/);
  assert.equal((await runCli(["skills", "push", folder], { env: box.env, cwd: box.root })).code, 1, "until then a push is refused");
  fake.skills.get("field-notes").deleted = false;
  assert.match((await sync("field-notes")).stdout, /sent v2\s+1 changed/, "restored, and the same command goes on");
  fake.reject("field-notes"); fake.skills.get("field-notes").deleted = true;

  rmSync(at(SKILL_MARKER_FILE));
  r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /A skill with this name was deleted/, "the library's own sentence");
  // a skill written on this computer has no marker until the next sync after the owner published it
  assert.match(r.stdout, /Your copy stays where it is\. .*within 30 days: Skills on the dashboard, then Deleted, then Restore/, "and what to do, as for an installed one");
});

test("a version the owner rejected is not sent again; one that waits from somewhere else is named", async () => {
  await installed();
  put({ "SKILL.md": md("# Mine") });
  assert.equal((await sync("field-notes")).code, 0);
  fake.reject("field-notes"); fake.reset();
  let r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /has exactly these files as v2, and the owner did not choose them\. v1 is in use/);
  assert.equal(uploads().length, 0);

  fake.arrive("field-notes", { seq: 3, label: "v3", files: { ...V1, "claude.md": "from Claude\n" } });
  put({ "SKILL.md": md("# Mine again") });
  r = await sync("field-notes");
  assert.equal(r.code, 0);
  assert.match(r.stdout, /sent v4/);
  assert.match(r.stdout, /v3, sent from somewhere else, waits for the owner too/);
});

test("--check says every one of these and does none of it", async () => {
  const quiet = async (says, ...more) => {
    const before = existsSync(folder) ? everything(folder) : null;
    const state = readFileSync(path.join(box.env.XDG_CONFIG_HOME, "phd", "state.json"), "utf8");
    fake.reset();
    const r = await sync("field-notes", "--check", ...more);
    assert.equal(r.code, 1, `${says}: ${r.stdout}`);
    assert.match(r.stdout, says);
    assert.deepEqual(existsSync(folder) ? everything(folder) : null, before);
    assert.equal(readFileSync(path.join(box.env.XDG_CONFIG_HOME, "phd", "state.json"), "utf8"), state);
    assert.ok(fake.requests.every((q) => q.method === "GET"), "only questions are asked");
    assert.equal(downloads().length, 0);
  };
  await sync("nobody-has-this");                                             // state.json exists from here on
  rmSync(root, { recursive: true, force: true });
  publishV(1, V1);
  await quiet(/would be installed/);
  put(V1);
  publishV(2, V2);
  await quiet(/v1 → v2.*not applied: --check/);                              // an old copy without a marker
  assert.equal((await sync("field-notes")).code, 0);
  put({ "SKILL.md": md("# Mine"), "new.md": "n\n" });
  await quiet(/would be sent as a new version.*1 changed, 1 added/, "--add");
  rmSync(at("new.md")); put({ "SKILL.md": V2["SKILL.md"] }); rmSync(at("scripts"), { recursive: true });
  await quiet(/would put back 1 missing file: scripts\/run\.sh/);
  rmSync(folder, { recursive: true }); fake.skills.clear(); fake.history.clear();
  put(V1);
  await quiet(/would be sent as a new skill/);
  await quiet(/files: .*SKILL\.md/);                           // each file is named before it goes: a private one among them is seen
  fake.arrive("field-notes", { seq: 1, label: "v1", files: { ...V1 } });
  const r = await sync("field-notes", "--check");
  assert.equal(r.code, 0, "it is where it can be from here");
  assert.match(r.stdout, /sent already v1/);
});

test("the folder's path is taken for its name; a folder elsewhere, a bad name and options without a name are refused with the way on", async () => {
  put(V1);
  let r = await sync(folder);
  assert.match(r.stdout, /field-notes\s+sent v1/);
  r = await sync(path.join(box.root, "work", "field-notes"));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /is not a skill in .*phd skills push <folder>/s);
  r = await sync("cs teacher - 1");
  assert.match(r.stderr, /is not a skill name/);
  fake.reset();
  r = await sync("--check");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /name the skill these options are for/);
  assert.equal(fake.requests.length, 0);
});

test("several names: one that cannot be done does not stop the others; the exit code says so", async () => {
  put(V1);
  put({ "SKILL.md": md("# B", "other") }, path.join(root, "other"));
  writeFileSync(path.join(root, "broken"), "a file");
  const r = await sync("field-notes", "broken", "other");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /field-notes\s+sent v1/);
  assert.match(r.stdout, /broken\s+a file with that name is in the way/);
  assert.match(r.stdout, /other\s+sent v1/);
});

test("a dashboard that names an older version with other files cannot make phd overwrite a folder", async () => {
  publishV(1, V1);
  put({ ...V1, "SKILL.md": md("# Mine") });
  const lie = createHash("sha256").update("not this folder").digest("hex");
  fake.history.set("field-notes", [{ seq: 1, label: "v1", files: { ...V1 }, state: "superseded", wasPublished: true, digest: lie }]);
  const before = everything(folder);
  const r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /cannot tell which one is newer/);
  assert.deepEqual(everything(folder), before);
});

/* ── one rule for both directions, while a version sent from here waits ─────────────────────── */

/** The files of this folder, without phd's note. */
const here = () => { const all = everything(folder); delete all[SKILL_MARKER_FILE]; return all; };
const BIG = "x y ".repeat(75_000);          // more than 256 KB: a small install leaves it in the cloud
const HEAVY = { ...V1, "data/big.txt": BIG };
async function small(files = HEAVY) {
  publishV(1, files);
  assert.equal((await runCli(["skills", "install", "field-notes", "--lite"], { env: box.env, cwd: box.root })).code, 0);
  fake.reset();
}

test("a removal that waits for the owner stays one: not put back here, not in the next version, and gone when it is published (#card1560)", async () => {
  await installed();
  rmSync(at("old.md"));
  assert.equal((await sync("field-notes", "--delete")).code, 0);
  assert.ok(!("old.md" in waiting()));
  let r = await sync("field-notes");
  assert.match(r.stdout, /sent already v2\. It waits for the owner/);
  assert.ok(!("old.md" in here()), "nobody asked for it back");

  put({ "SKILL.md": md("# Edited while it waits") });
  r = await sync("field-notes");
  assert.match(r.stdout, /sent v3\s+1 changed, 1 removed/);
  assert.match(r.stdout, /removed: old\.md/, "said again: the version that will be published is without it");
  assert.ok(!("old.md" in waiting()) && !("old.md" in here()));

  fake.publish("field-notes");
  assert.match((await sync("field-notes")).stdout, /the same here and in the library v3/);
  assert.ok(!("old.md" in here()));

  // turned down: nothing waits any more, so the file is the skill's again and comes back
  rmSync(at("references/guide.md"));
  await sync("field-notes", "--delete"); fake.reject("field-notes");
  assert.match((await sync("field-notes")).stdout, /put back 1 missing file: references\/guide\.md/);
});

test("somebody else's version is published while one sent from here waits: its new file comes here and stays in the next version, beside what was brought in here (#card1560)", async () => {
  await installed();
  fake.arrive("field-notes", { seq: 2, label: "v2", files: { ...V1, "theirs.md": "theirs\n" } });
  put({ "mine.md": "mine\n" }); rmSync(at("old.md"));
  assert.match((await sync("field-notes", "--add", "--delete")).stdout, /sent v3/);
  fake.publish("field-notes", 2);                                 // the older request; v3 goes on waiting
  let r = await sync("field-notes");
  assert.match(r.stdout, /field-notes\s+v1 → v2/);
  assert.deepEqual(Object.keys(here()).sort(), ["SKILL.md", "mine.md", "references/guide.md", "theirs.md"], "their file came, the removal still waits");
  assert.match(r.stdout, /Run it again to send yours\./, "v3 was made for v1: published as it is, it would take theirs.md out again");
  r = await sync("field-notes");
  assert.match(r.stdout, /sent v4\s+1 added, 1 removed/);
  assert.deepEqual(waiting(), here(), "v3 did not have theirs.md: it was not left out by anybody");
});

test("what a waiting version brought in stays in, also when it is missing here (#card1560)", async () => {
  await installed();
  put({ "topics/a.md": "a\n" }); await sync("field-notes", "--add");
  rmSync(at("topics/a.md")); put({ "SKILL.md": md("# Edited") });
  const r = await sync("field-notes");
  assert.equal(waiting()["topics/a.md"], "a\n", "gone here, and still in the skill: nobody took it out");
  assert.match(r.stdout, /not here, and still in the version that waits: topics\/a\.md/);
  assert.match(r.stdout, /take it out of the skill: phd skills sync field-notes --delete/);
  assert.match((await sync("field-notes", "--delete")).stdout, /sent v4/);
  assert.ok(!("topics/a.md" in waiting()));
});

test("what a waiting version changed and this folder no longer has is named, and so is that version when nothing is sent: the owner may still publish it (#card1560)", async () => {
  await installed();
  put({ "topics/a.md": "a\n", "references/guide.md": "two\n" }); rmSync(at("old.md"));
  await sync("field-notes", "--add", "--delete");
  rmSync(at("topics/a.md")); put({ "old.md": "old\n" });
  let r = await sync("field-notes", "--delete");
  assert.match(r.stdout, /sent v3\s+1 changed/);
  assert.match(r.stdout, /no longer as in v2: topics\/a\.md, old\.md/, "one that v2 brought in is out, one that it left out is back");
  assert.deepEqual(waiting(), { ...V1, "references/guide.md": "two\n" });

  // the last change is taken back as well: there is nothing to send, and v3 goes on waiting
  put({ "references/guide.md": "guide one\n" }); fake.reset();
  for (const args of [["--check"], []]) {
    r = await sync("field-notes", ...args);
    assert.match(r.stdout, /the same here and in the library v1/);
    assert.match(r.stdout, /v3, sent from here before, still waits for the owner, and it is different: references\/guide\.md/);
    assert.match(r.stdout, /if it should not be published, the owner presses Reject on the dashboard's Skills page/);
  }
  assert.equal(uploads().length, 0);
  fake.reject("field-notes");
  assert.match((await sync("field-notes")).stdout, /v2, sent from here before, still waits for the owner, and it is different: references\/guide\.md, topics\/a\.md, old\.md/, "turned down, v3 leaves the request before it open, on the Skills page too");
});

test("a text the owner turned down is here again while a later version waits: that one is named (#card1560)", async () => {
  await installed();
  put({ "references/guide.md": "first\n" }); await sync("field-notes"); fake.reject("field-notes");
  put({ "references/guide.md": "second\n" }); await sync("field-notes");
  put({ "references/guide.md": "first\n" });
  const r = await sync("field-notes");
  assert.match(r.stdout, /exactly these files as v2, and the owner did not choose them/);
  assert.match(r.stdout, /v3, sent from here before, still waits for the owner, and it is different: references\/guide\.md/);
});

test("a file whose change waits is missing here when somebody else's version comes: the update does not put the published text there, so the next version keeps the change (#card1560)", async () => {
  await installed();
  fake.arrive("field-notes", { seq: 2, label: "v2", files: { ...V1, "SKILL.md": md("# Theirs") } });
  put({ "references/guide.md": "mine\n" }); await sync("field-notes");
  rmSync(at("references/guide.md")); fake.publish("field-notes", 2);
  let r = await sync("field-notes");
  assert.match(r.stdout, /field-notes\s+v1 → v2/);
  assert.match(r.stdout, /not here, and still in the version that waits: references\/guide\.md/);
  assert.ok(!("references/guide.md" in here()), "as the answer says");
  r = await sync("field-notes");
  assert.match(r.stdout, /sent v4\s+1 changed/, "a file of the skill with other bytes, wherever they come from");
  assert.doesNotMatch(r.stdout, /in the cloud/, "nothing of a full install is");
  assert.deepEqual(waiting(), { ...V1, "SKILL.md": md("# Theirs"), "references/guide.md": "mine\n" }, "both changes");
});

test("a new file of one's own waits and is missing here, and somebody else's version adds one of that name: theirs does not take its place (#card1560)", async () => {
  await installed();
  fake.arrive("field-notes", { seq: 2, label: "v2", files: { ...V1, "topics/a.md": "theirs\n" } });
  put({ "topics/a.md": "mine\n" }); await sync("field-notes", "--add");
  rmSync(at("topics"), { recursive: true }); fake.publish("field-notes", 2);
  let r = await sync("field-notes");
  assert.match(r.stdout, /not here, and still in the version that waits: topics\/a\.md/);
  assert.ok(!("topics/a.md" in here()), "as the answer says");
  put({ "references/guide.md": "guide, edited\n" }); r = await sync("field-notes");
  assert.deepEqual(waiting(), { ...V1, "topics/a.md": "mine\n", "references/guide.md": "guide, edited\n" }, r.stdout);
  fake.reject("field-notes"); fake.reject("field-notes");
  r = await sync("field-notes");
  assert.equal(here()["topics/a.md"], "theirs\n", "decided: the published one comes");
});

test("an update that puts a deleted file back names it (#card1560)", async () => {
  await installed();
  rmSync(at("old.md"));
  publishV(2, { ...V1, "SKILL.md": md("# Second") });
  let r = await sync("field-notes", "--check");
  assert.match(r.stdout, /would put back, missing here: old\.md/);
  r = await sync("field-notes");
  assert.match(r.stdout, /field-notes\s+v1 → v2/);
  assert.match(r.stdout, /put back, missing here: old\.md/);
  assert.equal(here()["old.md"], "old\n");

  // one that the new version changed or dropped is not "put back"
  rmSync(at("old.md")); rmSync(at("references/guide.md"));
  publishV(3, { "SKILL.md": md("# Third"), "references/guide.md": "guide three\n" });
  r = await sync("field-notes");
  assert.doesNotMatch(r.stdout, /put back, missing here: .*old\.md/);
  assert.match(r.stdout, /put back, missing here: references\/guide\.md/, "deleted here, and here again with the new text");
});

test("a small install: a file that is missing here has become a large one, so it stays in the cloud and nothing says that it was put back, or removed (#card1561)", async () => {
  await small();
  rmSync(at("old.md"));
  publishV(2, { ...V1, "data/big.txt": BIG, "old.md": `${BIG}more` });
  for (const args of [["--check"], []]) assert.match((await sync("field-notes", ...args)).stdout, /the same here and in the library v2/, "what the check says is what happens");
  publishV(3, { ...V1, "data/big.txt": BIG }); await sync("field-notes");
  rmSync(at("old.md"));
  publishV(4, { ...V1, "SKILL.md": md("# Fourth"), "data/big.txt": BIG, "old.md": `${BIG}more` });
  for (const args of [["update", "field-notes", "--check"], ["sync", "field-notes", "--check"], ["sync", "field-notes"]]) {
    const r = await runCli(["skills", ...args], { env: box.env, cwd: box.root });
    assert.match(r.stdout, /v3 → v4/);
    assert.doesNotMatch(r.stdout, /put back|removed/, args.join(" "));
  }
  assert.ok(!("old.md" in here()));
});

test("a link in the place of a file that only the waiting version has is not taken for a deleted file (#card1560)", async () => {
  await installed();
  put({ "topics/a.md": "a\n" }); await sync("field-notes", "--add");
  const elsewhere = path.join(box.root, "elsewhere.md"); writeFileSync(elsewhere, "a\n");
  rmSync(at("topics/a.md")); symlinkSync(elsewhere, at("topics/a.md"));
  for (const args of [["--delete"], []]) {
    const r = await sync("field-notes", ...args);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /something phd cannot read is in the place of a library file/);
    assert.match(r.stdout, /topics\/a\.md/);
  }
  assert.equal(waiting()["topics/a.md"], "a\n");
});

test("a change that waits is not sent again because somebody else's version came after it (#card1560)", async () => {
  await installed();
  put({ "SKILL.md": md("# Mine") }); await sync("field-notes");
  fake.arrive("field-notes", { seq: 3, label: "v3", files: { ...V1, "references/guide.md": "somebody else\n" } });
  fake.reset();
  const r = await sync("field-notes");
  assert.equal(uploads().length, 0, r.stdout);
  assert.match(r.stdout, /sent already v2\. It waits for the owner/);
  assert.match(r.stdout, /v3, sent from somewhere else, waits for the owner too/);
});

test("an edit that goes back to an earlier text of one's own is sent: the owner publishes the newest version, and that one held the other text (#card1560)", async () => {
  await installed();
  for (const text of ["first\n", "second\n", "first\n"]) { put({ "references/guide.md": text }); await sync("field-notes"); }
  assert.deepEqual([fake.pending.get("field-notes").label, waiting()["references/guide.md"]], ["v4", "first\n"]);
  const r = await sync("field-notes");
  assert.match(r.stdout, /sent already v4\./, "said once, sent once");
});

test("the owner went back to a version sent from here: the text they took back is replaced here, never sent again (#card1560)", async () => {
  await installed();
  put({ "SKILL.md": md("# Mine") }); await sync("field-notes"); fake.publish("field-notes"); await sync("field-notes");
  publishV(3, { ...V1, "SKILL.md": md("# Mine"), "references/guide.md": "bad advice\n" }); await sync("field-notes");
  assert.equal(here()["references/guide.md"], "bad advice\n");
  fake.goBack("field-notes", 2);
  put({ "old.md": "one small edit\n" }); fake.reset();
  let r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /changed here AND in the library since v3/);
  assert.equal(uploads().length, 0);

  put({ "old.md": "old\n" });
  r = await sync("field-notes");
  assert.match(r.stdout, /field-notes\s+v3 → v2/);
  assert.equal(here()["references/guide.md"], "guide one\n");
});

test("a library file renamed in capital letters only is one file: it comes here renamed, and is named so when both sides changed (#card1560)", async () => {
  await installed({ "SKILL.md": md(), "docs/Readme.md": "read me\n", "old.md": "old\n" });
  publishV(2, { "SKILL.md": md("# Second"), "docs/README.md": "read me\n", "old.md": "old\n" });
  let r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(Object.keys(here()).sort(), ["SKILL.md", "docs/README.md", "old.md"]);
  publishV(3, { "SKILL.md": md("# Third"), "docs/readme.md": "read me, third\n", "old.md": "old\n" });
  r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual([Object.keys(here()).sort(), here()["docs/readme.md"]], [["SKILL.md", "docs/readme.md", "old.md"], "read me, third\n"]);

  publishV(4, { "SKILL.md": md("# Third"), "docs/README.md": "read me, third\n", "old.md": "old\n" });
  put({ "old.md": "mine\n" }); fake.reset();
  r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /renamed in v4: docs\/README\.md/);
  assert.doesNotMatch(r.stdout, /gone in v4|new in v4/);
  assert.equal(uploads().length, 0);
});

/* ── a person's own file is named and stays, and a yes covers what was named ────────────────── */

test("a small install and --add: the library's version comes first and the words about a file in the cloud are true, and a version that brings nothing here does not use the yes up (#card1561)", async () => {
  await small();
  put({ "data/big.txt": "mine\n", "notes.txt": "mine too\n" });
  const v2 = { ...V1, "SKILL.md": md("# Second"), "data/big.txt": BIG };
  publishV(2, v2);
  let r = await sync("field-notes", "--add");
  assert.match(r.stdout, /v1 → v2[^]*Run it again to send yours/);
  assert.match(r.stdout, /only here, not part of the skill: notes\.txt\n/);
  assert.match(r.stdout, /your own file, not sent: data\/big\.txt\. The skill has another file of that name/);

  rmSync(at("old.md")); publishV(3, { ...v2, "old.md": `${BIG}more` });
  assert.match((await sync("field-notes", "--add", "--check")).stdout, /would be sent as a new version/);
  r = await sync("field-notes", "--add");
  assert.match(r.stdout, /sent v4/, "old.md has become a large file, so nothing of v3 comes here");
  assert.deepEqual(Object.keys(waiting()).sort(), ["SKILL.md", "data/big.txt", "notes.txt", "old.md", "references/guide.md"], "and v4 keeps it");
});

test("a small install: a file of the person's at the place of one that is in the cloud is theirs, never sent by itself, and the words are true (#card1559)", async () => {
  await small();
  put({ "data/big.txt": "my own small note\n", "SKILL.md": md("# Edited") });
  let r = await sync("field-notes");
  assert.equal(r.code, 1, "with something to send, the person decides first");
  assert.doesNotMatch(r.stdout, /not part of/, "the skill does have a file of that name");
  assert.match(r.stdout, /nothing was sent: 1 file here is your own, not the skill's/);
  assert.match(r.stdout, /the skill has another file of that name, which this small install left in the cloud, and yours would take its place: data\/big\.txt/);
  assert.ok(!fake.pending.has("field-notes"));
  put({ "mine.txt": "private\n" });
  r = await sync("field-notes");
  assert.match(r.stdout, /nothing was sent: 2 files here are your own, not the skill's\n\s+not part of it: mine\.txt\n\s+the skill has another file of that name/, "each file is named once");
  rmSync(at("mine.txt"));

  put({ "SKILL.md": md() });
  r = await sync("field-notes");
  assert.match(r.stdout, /the same here and in the library v1/);
  assert.match(r.stdout, /your own file, not sent: data\/big\.txt\. The skill has another file of that name, which this small install left in the cloud/);
  assert.match(r.stdout, /move yours away, then phd skills fetch field-notes/);
  assert.doesNotMatch(r.stdout, /changed here|only here, not part of the skill/);

  // a waiting version that gets published does not turn it into an edit
  rmSync(at("data/big.txt")); put({ "SKILL.md": md("# Edited") }); await sync("field-notes");
  put({ "data/big.txt": "my own small note\n" }); fake.publish("field-notes"); fake.reset();
  r = await sync("field-notes");
  assert.equal(uploads().length, 0, r.stdout);
  assert.match(r.stdout, /your own file, not sent: data\/big\.txt/);

  r = await sync("field-notes", "--add");
  assert.equal(waiting()["data/big.txt"], "my own small note\n", "said, so it goes");
  assert.match(r.stdout, /in place of the skill's own file, which was in the cloud: data\/big\.txt/);
});

test("the library adds a large file where a small install has a private file: the private one stays and is not sent (#card1559)", async () => {
  await small(V1);
  put({ "data/notes.txt": "private\n" });
  publishV(2, { ...V1, "data/notes.txt": BIG }); fake.reset();
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.equal(uploads().length, 0);
  assert.equal(here()["data/notes.txt"], "private\n");
  assert.match(r.stdout, /your own file, not sent: data\/notes\.txt/);
});

test("a small install whose files were put back by hand to an older version is still a small one: the update leaves the large file in the cloud (#card1560)", async () => {
  await small();
  publishV(2, { ...HEAVY, "SKILL.md": md("# Second") }); await sync("field-notes");
  put({ "SKILL.md": HEAVY["SKILL.md"] });
  publishV(3, { ...HEAVY, "SKILL.md": md("# Third") }); fake.reset();
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.equal(here()["SKILL.md"], md("# Third"));
  assert.ok(!("data/big.txt" in here()) && marker().lite, r.stdout);
});

test("--add covers what the answer before it named: a file that came later is named first (#card1559)", async () => {
  await installed();
  put({ "one.md": "one\n", "SKILL.md": md("See one.md") });
  assert.match((await sync("field-notes")).stdout, /not part of it: one\.md/);
  put({ "private.txt": "came later\n" });
  let r = await sync("field-notes", "--add");
  assert.match(r.stdout, /sent v2/);
  assert.ok("one.md" in waiting() && !("private.txt" in waiting()));
  assert.match(r.stdout, /only here, not part of the skill: private\.txt/);
  await sync("field-notes", "--add");
  assert.ok("private.txt" in waiting(), "named now, and said again");
});

test("a yes to the question sends the files it named, not one that appeared while it was open (#card1559)", async () => {
  await installed();
  const api = createApi({ url: fake.url, token: TEST_TOKEN }), one = (add) => syncSkill({ api, env: box.env, root, name: "field-notes", add });
  put({ "new.md": "new\n", "SKILL.md": md("See new.md") });
  const asked = await one(false);
  assert.deepEqual([asked.outcome, asked.own], ["added", ["new.md"]]);
  put({ "private.txt": "appeared while the question was open\n" });
  const r = await one(new Set(asked.own));                       // what the command passes on after a yes
  assert.deepEqual([r.outcome, r.added, r.own], ["sent", ["new.md"], ["private.txt"]]);
  assert.ok(!("private.txt" in waiting()));
});

test("the first time a skill is sent, a file that looks like a key is named and stays until the person says so (#card1580)", async () => {
  put({ ...V1, "id_rsa": "key\n", "references/credentials.json": "{}\n" });
  for (const args of [["--check"], []]) {
    const r = await sync("field-notes", ...args);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /nothing was sent: 2 files here are not part of the skill in the library[\s\S]*id_rsa, references\/credentials\.json/);
    assert.match(r.stdout, /a key or password may be in: id_rsa, references\/credentials\.json/);
    assert.match(r.stdout, /send them too: phd skills sync field-notes --add\s+or move them out of the folder/);
    assert.equal(uploads().length + puts().length, 0);
  }
  // a second key file came after that answer: the yes does not cover it
  put({ "references/server.pem": "key\n" });
  let r = await sync("field-notes", "--add");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /not part of it: references\/server\.pem/);
  assert.equal(uploads().length, 0);
  rmSync(at("references/server.pem"));
  r = await sync("field-notes", "--add");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(waiting(), { ...V1, "id_rsa": "key\n", "references/credentials.json": "{}\n" });
});

test("moved out of the folder, the key files are forgotten and the skill goes whole in one step (#card1580)", async () => {
  put({ ...V1, ".npmrc": "token\n" });
  assert.equal((await sync("field-notes")).code, 1);
  rmSync(at(".npmrc"));
  const r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(waiting(), V1);
});

test("phd's own half-written file of a save that was killed is neither sent nor shown as the person's (#card1559)", async () => {
  await installed();
  put({ "topics/.phd-save-0123456789ab.tmp": "half a file\n", "new.md": "new\n" });
  const r = await sync("field-notes", "--add");
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(Object.keys(waiting()).sort(), [...Object.keys(V1), "new.md"].sort());
  assert.doesNotMatch(r.stdout, /phd-save/);
});

/* ── true words, and the next step (#card1561) ──────────────────────────────────────────────── */

test("a run that brought the library's version says that nothing was sent, and names the files that --add meant (#card1561)", async () => {
  await installed();
  put({ "new.md": "new\n" });
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  const r = await sync("field-notes", "--add");
  assert.match(r.stdout, /field-notes\s+v1 → v2\s+1 file, 10 B\n/, "and nothing about the cloud: every file is here");
  assert.match(r.stdout, /nothing was sent: this run brought the library's version\. Run it again to send yours\./);
  assert.match(r.stdout, /only here, not part of the skill: new\.md/);
  assert.match((await sync("field-notes", "--add")).stdout, /sent v3\s+1 added/);
});

test("the same when that file came after the last answer: --add was typed, and the update used it up (#card1561)", async () => {
  await installed();
  put({ "private.txt": "p\n" });
  assert.match((await sync("field-notes")).stdout, /not part of the skill: private\.txt/);
  rmSync(at("private.txt"));
  put({ "new.md": "new\n" });
  publishV(2, { ...V1, "references/guide.md": "guide two\n" });
  const r = await sync("field-notes", "--add");
  assert.match(r.stdout, /v1 → v2/);
  assert.match(r.stdout, /nothing was sent: this run brought the library's version\. Run it again to send yours\./);
  assert.match(r.stdout, /not part of the skill: new\.md/);
  assert.match((await sync("field-notes", "--add")).stdout, /sent v3\s+1 added/);
});

test("the person's own file is in the way of an update: nothing moves, and the answer says what to do (#card1561)", async () => {
  await installed();
  put({ "topics/new.md": "my own\n" });
  publishV(2, { ...V1, "SKILL.md": md("# Two"), "topics/new.md": "the library's\n" });
  const before = everything(folder);
  const r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /it holds files of your own where library files would go\s+topics\/new\.md\s+Rename them or move them out of the folder, then run this again\./);
  assert.deepEqual(everything(folder), before);
});

test("sent is what the dashboard confirms: an empty answer to the last step is no success, and the way on works (#card1561)", async () => {
  await installed();
  put({ "SKILL.md": md("# Edited") });
  fake.failNext.push({ match: /POST .*\/commit/, status: 200, body: {}, times: 1 });
  let r = await sync("field-notes");
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.stdout, /✓.*sent/);
  assert.match(r.stdout, /the dashboard did not confirm the new version, so it may not have arrived\s+Send it again: what has arrived is not sent twice\./);
  r = await sync("field-notes");
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(waiting()["SKILL.md"], md("# Edited"));
});

test("what the dashboard will point out is said in words, with the word it uses; one this version does not know is shown as it is (#card1561)", async () => {
  await installed();
  put({ "SKILL.md": md("# Edited") });
  fake.pushFlags = ["noindex", "links", "newer-flag"];
  assert.match((await sync("field-notes")).stdout, /it will point out: it is large and has no index\.md \(noindex\); SKILL\.md or index\.md names a file that is not in the skill \(links\); newer-flag/);
});
