/**
 * `phd skills fetch <name> [<path>…]` — one large file a lite install left in the cloud.
 *
 * Run as a person runs it, over real HTTP against the fake dashboard, in a sandboxed home. Proven:
 *  - exactly the file asked for is downloaded, verified, and recorded in the marker;
 *  - it STAYS: an update keeps it here and current, and removes it only when the version drops it;
 *  - what is refused: a copy that is not the published version (update first), a path that is not
 *    a file of the skill, the person's own file or edit in that place, a link on the way, bytes
 *    that do not match their SHA-256 — each without touching anything.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { SKILL_MARKER_FILE } from "../lib/skillPaths.mjs";
import { cleanup, makeRepo, runCli, sandbox } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

const DEVICE = "dev_eeeeeeeeeeeeeeeeeeeeeeee";
const sha = (v) => createHash("sha256").update(v).digest("hex");
const TABLE = Buffer.alloc(300_000, 7), OTHER = Buffer.alloc(400_000, 9);
const V1 = { "SKILL.md": "---\nname: big-skill\ndescription: Big.\n---\n# big\n", "data/table.bin": TABLE, "data/other.bin": OTHER, "data/small.txt": "small\n" };

let fake, box, repo;
const skills = (args = [], opts = {}) => runCli(["skills", ...args], { env: box.env, cwd: repo, ...opts });
const userDir = (...rest) => path.join(box.claudeDir, "skills", "big-skill", ...rest);
const marker = (base = userDir()) => JSON.parse(readFileSync(path.join(base, SKILL_MARKER_FILE), "utf8"));
const fileCalls = () => fake.calls("/api/skills/big-skill/file", "GET").map((q) => q.query.path).sort();

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(async () => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.skills.clear(); fake.skillTamper.clear(); fake.installs.clear(); fake.manifestPatch = null; fake.failNext.length = 0;
  fake.devices.set(DEVICE, { id: DEVICE, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n" });
  fake.skills.set("big-skill", { description: "Big.", seq: 1, label: "v1", files: { ...V1 } });
  const r = await skills(["install", "big-skill", "--lite"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  fake.reset();
});

test("with no path it says which files are in the cloud and downloads nothing; with a path it brings exactly that file and records it", async () => {
  let r = await skills(["fetch", "big-skill"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /2 files left in the cloud/);
  assert.match(r.stdout, /data\/other\.bin/);
  assert.match(r.stdout, /data\/table\.bin/);
  assert.deepEqual(fileCalls(), []);

  r = await skills(["fetch", "big-skill", "data/table.bin"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /data\/table\.bin/);
  assert.match(r.stdout, /stays on this machine/);
  assert.deepEqual(fileCalls(), ["data/table.bin"], "one file asked for → one file downloaded");
  assert.ok(readFileSync(userDir("data", "table.bin")).equals(TABLE));
  assert.equal(existsSync(userDir("data", "other.bin")), false);
  const m = marker();
  assert.equal(m.files["data/table.bin"], sha(TABLE));
  assert.deepEqual(m.kept, ["data/table.bin"]);
  assert.equal(m.lite, true, "the install is still a lite one");
  assert.ok(fake.requests.every((q) => q.path !== "/api/skills/big-skill/manifest" || q.query.published === "1"), "only published is ever asked for");

  fake.reset();
  r = await skills(["fetch", "big-skill", "data/table.bin"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /already here/);
  assert.deepEqual(fileCalls(), []);
  assert.match((await skills(["fetch", "big-skill"])).stdout, /1 file left in the cloud/);
});

test("a fetched file stays: an update keeps it here and current, leaves the other large file in the cloud, and removes it when the version drops it", async () => {
  assert.equal((await skills(["fetch", "big-skill", "data/table.bin"])).code, 0);
  const table2 = Buffer.alloc(310_000, 3);
  fake.skills.set("big-skill", { seq: 2, label: "v2", files: { ...V1, "data/table.bin": table2, "SKILL.md": V1["SKILL.md"] + "two\n" } });
  fake.reset();
  let r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.ok(readFileSync(userDir("data", "table.bin")).equals(table2), "the kept file follows the published version");
  assert.equal(existsSync(userDir("data", "other.bin")), false, "a large file nobody asked for stays in the cloud");
  assert.deepEqual(fileCalls(), ["SKILL.md", "data/table.bin"]);
  let m = marker();
  assert.equal(m.lite, true);
  assert.deepEqual(m.kept, ["data/table.bin"]);

  const { "data/table.bin": _gone, ...rest } = V1;
  fake.skills.set("big-skill", { seq: 3, label: "v3", files: rest });
  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(existsSync(userDir("data", "table.bin")), false);
  m = marker();
  assert.equal("kept" in m, false);
  assert.equal("data/table.bin" in m.files, false);
});

test("a copy that is not the published version is told to update first; a path that is not a file of the skill is refused; nothing is downloaded", async () => {
  let r = await skills(["fetch", "big-skill", "nope.bin", "../outside.bin", "/etc/hosts"]);
  assert.equal(r.code, 1);
  assert.equal((r.stdout.match(/is not a file of this skill/g) ?? []).length, 3);
  assert.deepEqual(fileCalls(), []);

  fake.skills.set("big-skill", { seq: 2, label: "v2", files: { ...V1, "SKILL.md": "# two\n" } });
  r = await skills(["fetch", "big-skill", "data/table.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /publishes v2 and this machine holds v1/);
  assert.match(r.stdout, /phd skills update/);
  assert.deepEqual(fileCalls(), []);
  assert.equal(existsSync(userDir("data", "table.bin")), false);
});

test("the person's own file in that place is never replaced without --force; a link on the way is never written through", async () => {
  writeFileSync(userDir("data", "table.bin"), "my own table\n");
  let r = await skills(["fetch", "big-skill", "data/table.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /a file of your own is in its place/);
  assert.equal(readFileSync(userDir("data", "table.bin"), "utf8"), "my own table\n");
  assert.deepEqual(fileCalls(), []);

  r = await skills(["fetch", "big-skill", "data/table.bin", "--force"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.ok(readFileSync(userDir("data", "table.bin")).equals(TABLE));

  const elsewhere = path.join(box.root, "elsewhere");
  mkdirSync(elsewhere);
  renameSync(userDir("data"), path.join(box.root, "data-moved"));
  symlinkSync(elsewhere, userDir("data"));
  fake.reset();
  r = await skills(["fetch", "big-skill", "data/other.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /symbolic link/);
  assert.equal(existsSync(path.join(elsewhere, "other.bin")), false, "nothing was written behind the link");
  assert.deepEqual(fileCalls(), []);
});

test("a skill of another dashboard: fetch stops and says what to do (#card1561)", async () => {
  writeFileSync(userDir(SKILL_MARKER_FILE), JSON.stringify({ ...marker(), library: "https://elsewhere.example" }));
  const r = await skills(["fetch", "big-skill", "data/table.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /it was installed from another dashboard\s+To have it from this one, move the folder away, then install it again\./);
  assert.deepEqual(fileCalls(), []);
});

test("bytes that do not match their SHA-256 are refused: no file appears and the marker stays as it was", async () => {
  fake.skillTamper.set("data/table.bin", Buffer.alloc(300_000, 8));
  const before = readFileSync(path.join(userDir(), SKILL_MARKER_FILE), "utf8");
  const r = await skills(["fetch", "big-skill", "data/table.bin", "data/other.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /data\/table\.bin {2}a file arrived with different bytes/);
  assert.equal(existsSync(userDir("data", "table.bin")), false);
  assert.ok(readFileSync(userDir("data", "other.bin")).equals(OTHER), "the honest file beside it still arrived");
  const m = marker();
  assert.deepEqual(m.kept, ["data/other.bin"]);
  assert.equal("data/table.bin" in m.files, false);
  assert.notEqual(before, JSON.stringify(m));
  assert.deepEqual(readdirSync(path.join(box.claudeDir, "skills")).filter((n) => n.startsWith(".phd-staging-")), [], "no staging folder is left behind");
});

test("the edges: not installed, the person's own folder, a bad name, no name, --project", async () => {
  let r = await skills(["fetch", "other-skill", "x.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /is not installed for you/);

  mkdirSync(path.join(box.claudeDir, "skills", "mine"), { recursive: true });
  writeFileSync(path.join(box.claudeDir, "skills", "mine", "SKILL.md"), "# mine\n");
  r = await skills(["fetch", "mine", "x.bin"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /your own/);

  assert.match((await skills(["fetch", "Bad_Name"])).stderr, /is not a skill name/);
  assert.match((await skills(["fetch"])).stderr, /name the skill/);

  assert.equal((await skills(["install", "big-skill", "--lite", "--project"])).code, 0);
  fake.reset();
  r = await skills(["fetch", "big-skill", "data/other.bin", "--project"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const projectDir = path.join(repo, ".claude", "skills", "big-skill");
  assert.ok(readFileSync(path.join(projectDir, "data", "other.bin")).equals(OTHER));
  assert.deepEqual(marker(projectDir).kept, ["data/other.bin"]);
  assert.equal(existsSync(userDir("data", "other.bin")), false, "the copy for you was not touched");
});

test("a file written by hand while its download runs is not replaced: the person's stays, and the answer says so (#card1560)", async () => {
  fake.slowPaths.set("/api/skills/big-skill/file", 700);
  const run = skills(["fetch", "big-skill", "data/table.bin"]);
  try {
    while (!fileCalls().length) await new Promise((r) => setTimeout(r, 10));       // the disk was looked at, and the bytes are on their way
    mkdirSync(userDir("data"), { recursive: true });
    writeFileSync(userDir("data", "table.bin"), "written by hand\n");
  } finally { await run; fake.slowPaths.clear(); }
  const r = await run;
  assert.equal(r.code, 1);
  assert.match(r.stdout, /data\/table\.bin.*it was written here while the download ran, and yours stays/);
  assert.equal(readFileSync(userDir("data", "table.bin"), "utf8"), "written by hand\n");
  assert.ok(!("data/table.bin" in marker().files), "and it is not recorded as the library's");
});
