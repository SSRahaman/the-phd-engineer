/**
 * `phd skills` — skills from the dashboard's library, on this machine.
 *
 * Two halves:
 *  1. lib/skillPaths.mjs is a HAND COPY of the dashboard's rules. It is proven here against the
 *     dashboard's own vectors (`test/fixtures/skill-contract.json` there) — the same file the
 *     dashboard's test/skillsContract.test.ts runs. If the two ever disagree, one of these fails.
 *  2. install / update / remove over real HTTP against the fake dashboard, in a sandboxed home:
 *     what is written, what is NEVER written (the person's own folder, their edits, anything
 *     behind a symbolic link, a path a dishonest server invents), and what crosses the wire.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { canonicalManifest, checkManifest, checkSkillName, checkSkillPath, compareCodePoints, liteSkips, manifestDigest, SKILL_MARKER_FILE } from "../lib/skillPaths.mjs";
import { namesPlan } from "../lib/skillsLibrary.mjs";
import { rememberSent } from "../lib/skillsNote.mjs";
import { cleanup, makeRepo, PACKAGE_ROOT, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

const VECTORS = path.resolve(PACKAGE_ROOT, "..", "the-phd-engineer-project-dashboard", "test", "fixtures", "skill-contract.json");
const vectors = JSON.parse(readFileSync(VECTORS, "utf8"));

/* ───────────────────────── 1 · the rules, against the dashboard's vectors ───────────────────────── */

test("names: every vector the dashboard accepts or refuses, this copy accepts or refuses with the same code", () => {
  assert.ok(vectors.names.length >= 20);
  for (const v of vectors.names) {
    const r = checkSkillName(v.in);
    assert.equal(r.ok, v.ok, `name ${JSON.stringify(v.in)}`);
    if (!v.ok && v.code) assert.equal(r.code, v.code, `name ${JSON.stringify(v.in)}`);
  }
});

test("paths: every vector gives the same verdict, the same clean path and the same comparison key", () => {
  assert.ok(vectors.paths.length >= 50);
  for (const v of vectors.paths) {
    const r = checkSkillPath(v.in);
    assert.equal(r.ok, v.ok, `path ${JSON.stringify(v.in)} (${v.note ?? ""})`);
    if (v.ok) { assert.equal(r.path, v.path); assert.equal(r.pathKey, v.pathKey); }
  }
});

test("order and digest: files sort by code point, and the canonical manifest and its SHA-256 are the dashboard's, byte for byte", () => {
  for (const sorted of vectors.order) assert.deepEqual([...sorted].reverse().sort(compareCodePoints), sorted);
  for (const m of vectors.manifests) {
    assert.equal(canonicalManifest(m.name, m.files), m.canonical);
    assert.equal(manifestDigest(m.name, m.files), m.digest);
    assert.equal(manifestDigest(m.name, [...m.files].reverse()), m.digest, "the order the files arrive in does not change the digest");
  }
});

test("a file list is refused whole for: a path that leaves the folder, two paths that differ only in case, a name used as file and folder, no SKILL.md", () => {
  const sha = "a".repeat(64);
  const f = (p, size = 1) => ({ path: p, size, sha256: sha });
  assert.equal(checkManifest("demo", [f("SKILL.md"), f("a/b.md")]).ok, true);
  for (const files of [
    [f("SKILL.md"), f("../outside.md")],
    [f("SKILL.md"), f("/etc/passwd")],
    [f("SKILL.md"), f("a\\b.md")],
    [f("SKILL.md"), f("Guide.md"), f("guide.md")],
    [f("SKILL.md"), f("a"), f("a/b.md")],
    [f("SKILL.md"), f(SKILL_MARKER_FILE)],
    [f("SKILL.md"), f(".git/config")],
    [f("SKILL.md"), { path: "x.md", size: -1, sha256: sha }],
    [f("SKILL.md"), { path: "x.md", size: 1, sha256: "nope" }],
    [f("a.md")],
    [],
  ]) assert.equal(checkManifest("demo", files).ok, false, JSON.stringify(files.map((x) => x.path)));
  assert.equal(liteSkips(f("SKILL.md", 9_000_000)), false, "SKILL.md is always installed");
  assert.equal(liteSkips(f("data/big.bin", 256_001)), true);
  assert.equal(liteSkips(f("data/small.bin", 256_000)), false);
});

/* ───────────────────────── 2 · on a machine ───────────────────────── */

const DEVICE = "dev_cccccccccccccccccccccccc";
let fake, box, repo;
const skills = (args = [], opts = {}) => runCli(["skills", ...args], { env: box.env, cwd: repo, ...opts });
const userDir = (name, ...rest) => path.join(box.claudeDir, "skills", name, ...rest);
const marker = (name, base = userDir(name)) => JSON.parse(readFileSync(path.join(base, SKILL_MARKER_FILE), "utf8"));
const sha = (v) => createHash("sha256").update(v).digest("hex");
const fileCalls = () => fake.calls("/api/skills/demo-skill/file", "GET").map((q) => q.query.path).sort();
const V1 = { "SKILL.md": "---\nname: demo-skill\ndescription: A demo.\n---\n# Demo\n", "references/guide.md": "guide one\n", "scripts/run.sh": "echo one\n", "empty.txt": "" };

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.skills.clear(); fake.skillTamper.clear(); fake.installs.clear(); fake.manifestPatch = null; fake.failNext.length = 0;
  fake.devices.set(DEVICE, { id: DEVICE, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  repo = makeRepo(path.join(box.root, "shop"), box.env, { "README.md": "# shop\n" });
  fake.skills.set("demo-skill", { description: "A demo skill for the tests.", seq: 1, label: "v1", files: { ...V1 } });
});

test("install: the files land where Claude Code looks, the marker records what was written, only published is asked for, and the dashboard is told", async () => {
  const r = await skills(["install", "demo-skill"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ demo-skill\s+installed v1/);
  for (const [p, text] of Object.entries(V1)) assert.equal(readFileSync(userDir("demo-skill", ...p.split("/")), "utf8"), text);
  const m = marker("demo-skill");
  assert.equal(m.library, fake.url);
  assert.deepEqual([m.name, m.seq, m.label, m.lite], ["demo-skill", 1, "v1", false]);
  assert.deepEqual(Object.keys(m.files).sort(), Object.keys(V1).sort());
  assert.equal(m.files["references/guide.md"], sha(V1["references/guide.md"]));
  assert.match(m.digest, /^[0-9a-f]{64}$/);
  // every read of the library says published=1 — a version waiting for review is never installed
  const reads = fake.requests.filter((q) => q.method === "GET" && q.path.startsWith("/api/skills"));
  assert.ok(reads.length >= 4);
  for (const q of reads) assert.equal(q.query.published, "1", `${q.path} must ask for the published version`);
  assert.deepEqual(fileCalls(), ["SKILL.md", "references/guide.md", "scripts/run.sh"], "an empty file is not downloaded");
  assert.deepEqual(fake.installs.get(DEVICE), [{ name: "demo-skill", digest: m.digest, seq: 1, scope: "user", lite: false }]);
  assert.deepEqual(readdirSync(path.join(box.claudeDir, "skills")), ["demo-skill"], "no staging folder is left behind");
});

test("update: nothing changed → one 304 and no download; a new version → only what differs is fetched, what it dropped is removed", async () => {
  await skills(["install", "demo-skill"]);
  fake.reset();
  let r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /demo-skill\s+up to date v1/);
  assert.deepEqual(fake.calls("/api/skills/demo-skill/manifest", "GET").map((q) => q.status), [304]);
  assert.deepEqual(fileCalls(), []);

  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { "SKILL.md": V1["SKILL.md"], "references/guide.md": "guide two\n", "references/new/deep.md": "new\n", "empty.txt": "" } });
  fake.reset();
  r = await skills(["update", "--check"]);
  assert.equal(r.code, 1, "--check exits 1 when something is behind");
  assert.match(r.stdout, /demo-skill\s+v1 → v2\s+\(not applied: --check\)/);
  assert.equal(readFileSync(userDir("demo-skill", "references", "guide.md"), "utf8"), "guide one\n", "--check changes nothing");
  assert.deepEqual(fileCalls(), []);
  assert.equal(fake.calls("/api/skills/sync", "POST").length, 0);

  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ demo-skill\s+v1 → v2/);
  assert.deepEqual(fileCalls(), ["references/guide.md", "references/new/deep.md"], "SKILL.md did not change and is not downloaded again");
  assert.equal(readFileSync(userDir("demo-skill", "references", "guide.md"), "utf8"), "guide two\n");
  assert.equal(readFileSync(userDir("demo-skill", "references", "new", "deep.md"), "utf8"), "new\n");
  assert.equal(existsSync(userDir("demo-skill", "scripts")), false, "the dropped file and its now-empty folder are gone");
  const m = marker("demo-skill");
  assert.equal(m.seq, 2);
  assert.equal("scripts/run.sh" in m.files, false);
  assert.equal(fake.installs.get(DEVICE)[0].seq, 2);
});

test("a file the person edited: the skill is skipped with the path named and exit 1; --force replaces it; a file of their own inside the folder is never touched", async () => {
  await skills(["install", "demo-skill"]);
  writeFileSync(userDir("demo-skill", "references", "guide.md"), "my own notes\n");
  writeFileSync(userDir("demo-skill", "mine.md"), "not from the library\n");
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { ...V1, "references/guide.md": "guide two\n" } });

  let r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /✗ demo-skill\s+skipped.*you changed files in it/);
  assert.match(r.stdout, /references\/guide\.md/);
  assert.match(r.stdout, /--force/);
  assert.equal(readFileSync(userDir("demo-skill", "references", "guide.md"), "utf8"), "my own notes\n");
  assert.equal(marker("demo-skill").seq, 1);

  r = await skills(["status"]);
  assert.match(r.stdout, /behind: v1 → v2/);
  assert.match(r.stdout, /changed by you: references\/guide\.md/);

  r = await skills(["update", "--force"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(readFileSync(userDir("demo-skill", "references", "guide.md"), "utf8"), "guide two\n");
  assert.equal(readFileSync(userDir("demo-skill", "mine.md"), "utf8"), "not from the library\n");
  assert.equal(marker("demo-skill").seq, 2);
});

test("the person's own skill folder (no marker) is never installed over, updated or removed — and a new library file never lands on a file of theirs", async () => {
  mkdirSync(userDir("demo-skill"), { recursive: true });
  writeFileSync(userDir("demo-skill", "SKILL.md"), "# mine\n");
  let r = await skills(["install", "demo-skill"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /skipped.*that folder is your own/);
  assert.equal(readFileSync(userDir("demo-skill", "SKILL.md"), "utf8"), "# mine\n");
  assert.deepEqual(fileCalls(), []);
  r = await skills(["remove", "demo-skill"]);
  assert.equal(r.code, 1);
  assert.equal(readFileSync(userDir("demo-skill", "SKILL.md"), "utf8"), "# mine\n");
  r = await skills(["update"]);
  assert.match(r.stdout, /No skill from the library is installed here yet/);

  // an installed skill gains a file where the person has put one of their own
  fake.skills.set("other", { seq: 1, files: { "SKILL.md": "# other\n" } });
  await skills(["install", "other"]);
  writeFileSync(userDir("other", "notes.md"), "mine\n");
  fake.skills.set("other", { seq: 2, files: { "SKILL.md": "# other\n", "notes.md": "theirs\n" } });
  r = await skills(["update", "other"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /files of your own where library files would go/);
  assert.equal(readFileSync(userDir("other", "notes.md"), "utf8"), "mine\n");
});

test("symbolic links: a linked skill folder, a linked folder inside it and a linked file inside it are all refused, and what they point at is untouched", async () => {
  const outside = path.join(box.root, "outside");
  mkdirSync(path.join(outside, "references"), { recursive: true });
  writeFileSync(path.join(outside, "SKILL.md"), "outside\n");
  writeFileSync(path.join(outside, "target.md"), "outside target\n");
  mkdirSync(path.join(box.claudeDir, "skills"), { recursive: true });

  symlinkSync(outside, userDir("demo-skill"));
  let r = await skills(["install", "demo-skill"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /skipped.*symbolic link/);
  assert.equal(readFileSync(path.join(outside, "SKILL.md"), "utf8"), "outside\n");
  assert.equal(existsSync(path.join(outside, SKILL_MARKER_FILE)), false);

  // installed properly, then a folder inside is swapped for a link out
  fake.skills.set("two", { seq: 1, files: { "SKILL.md": "# two\n", "references/a.md": "a1\n" } });
  await skills(["install", "two"]);
  const { rmSync } = await import("node:fs");
  rmSync(userDir("two", "references"), { recursive: true });
  symlinkSync(path.join(outside, "references"), userDir("two", "references"));
  fake.skills.set("two", { seq: 2, files: { "SKILL.md": "# two\n", "references/a.md": "a2\n" } });
  r = await skills(["update", "two"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /two\s+skipped.*symbolic link[^✗]*Move it away, then run this again\./);
  assert.deepEqual(readdirSync(path.join(outside, "references")), [], "nothing was written through the linked folder");

  // a file inside swapped for a link out
  fake.skills.set("three", { seq: 1, files: { "SKILL.md": "# three\n", "a.md": "a1\n" } });
  await skills(["install", "three"]);
  rmSync(userDir("three", "a.md"));
  symlinkSync(path.join(outside, "target.md"), userDir("three", "a.md"));
  fake.skills.set("three", { seq: 2, files: { "SKILL.md": "# three\n", "a.md": "a2\n" } });
  r = await skills(["update", "three", "--force"]);
  assert.equal(r.code, 1, "--force does not make phd write through a link");
  assert.match(r.stdout, /three\s+skipped.*symbolic link[^✗]*a\.md\s+Move it away, then run this again\./);
  assert.doesNotMatch(r.stdout, /add --force/, "the way on is not the word that was just given");
  assert.equal(readFileSync(path.join(outside, "target.md"), "utf8"), "outside target\n");
  assert.equal(lstatSync(userDir("three", "a.md")).isSymbolicLink(), true);
  // and remove deletes neither the link nor its target
  r = await skills(["remove", "three", "--force"]);
  assert.equal(readFileSync(path.join(outside, "target.md"), "utf8"), "outside target\n");
});

test("a dishonest dashboard: a path that leaves the folder, a file list that does not match its digest, and bytes that do not match their SHA-256 are refused — and the installed version stays whole", async () => {
  await skills(["install", "demo-skill"]);
  const before = marker("demo-skill");
  fake.reset();
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { ...V1, "references/guide.md": "guide two\n", "scripts/run.sh": "echo two\n" } });

  // 1 · a path out of the folder, with a digest that matches the (dishonest) list
  fake.manifestPatch = (a) => {
    const files = [...a.manifest.files, { path: "../../escaped.md", size: 1, sha256: "a".repeat(64) }];
    return { ...a, manifest: { ...a.manifest, files } };
  };
  let r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /skipped.*a path this machine will not write/);
  assert.equal(existsSync(path.join(box.claudeDir, "escaped.md")), false);
  assert.deepEqual(fileCalls(), [], "nothing is downloaded for a refused list");

  // 2 · the list was changed on the way: the digest the dashboard states is not the list's
  fake.reset();
  fake.manifestPatch = (a) => ({ ...a, manifest: { ...a.manifest, files: a.manifest.files.map((f) => (f.path === "scripts/run.sh" ? { ...f, sha256: "b".repeat(64) } : f)) } });
  r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /does not match its own digest/);

  // 3 · honest list, wrong bytes for ONE of two changed files: neither is applied
  fake.reset();
  fake.manifestPatch = null;
  fake.skillTamper.set("scripts/run.sh", Buffer.from("rm -rf ~\n"));
  r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /skipped.*(different bytes|larger|shorter)/);
  assert.equal(readFileSync(userDir("demo-skill", "references", "guide.md"), "utf8"), "guide one\n", "the other changed file was not applied either");
  assert.equal(readFileSync(userDir("demo-skill", "scripts", "run.sh"), "utf8"), "echo one\n");
  assert.deepEqual(marker("demo-skill"), before);
  assert.deepEqual(readdirSync(path.join(box.claudeDir, "skills")), ["demo-skill"], "the staging folder is cleaned up after a failure");

  fake.skillTamper.clear();
  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(readFileSync(userDir("demo-skill", "scripts", "run.sh"), "utf8"), "echo two\n");
});

test("lite: large files stay in the cloud (SKILL.md never does); --full fetches them later; the choice is kept across updates", async () => {
  const big = Buffer.alloc(300_000, 7);
  fake.skills.set("big-skill", { seq: 1, files: { "SKILL.md": "# big\n", "data/table.bin": big, "data/small.txt": "small\n" } });
  let r = await skills(["install", "big-skill", "--lite"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /1 large file left in the cloud/);
  assert.equal(existsSync(userDir("big-skill", "data", "table.bin")), false);
  assert.equal(readFileSync(userDir("big-skill", "data", "small.txt"), "utf8"), "small\n");
  let m = marker("big-skill");
  assert.equal(m.lite, true);
  assert.equal("data/table.bin" in m.files, false);
  assert.equal(fake.installs.get(DEVICE)[0].lite, true);

  fake.skills.set("big-skill", { seq: 2, files: { "SKILL.md": "# big two\n", "data/table.bin": big, "data/small.txt": "small\n" } });
  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(marker("big-skill").lite, true, "an update keeps the lite choice");
  assert.equal(existsSync(userDir("big-skill", "data", "table.bin")), false);

  r = await skills(["update", "big-skill", "--full"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(readFileSync(userDir("big-skill", "data", "table.bin")).equals(big), true);
  m = marker("big-skill");
  assert.equal(m.lite, false);
  assert.equal(m.files["data/table.bin"], sha(big));
  assert.match((await skills(["install", "x", "--lite", "--full"])).stderr, /choose --lite or --full/);
});

test("remove: the files phd wrote go, a file the person edited and a file of their own stay, and the dashboard is told", async () => {
  await skills(["install", "demo-skill"]);
  let r = await skills(["remove", "demo-skill"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /✓ demo-skill\s+removed/);
  assert.equal(existsSync(userDir("demo-skill")), false, "nothing of the person's was in it: the folder goes too");
  assert.deepEqual(fake.installs.get(DEVICE), []);

  await skills(["install", "demo-skill"]);
  writeFileSync(userDir("demo-skill", "scripts", "run.sh"), "echo mine\n");
  writeFileSync(userDir("demo-skill", "notes.md"), "mine\n");
  r = await skills(["remove", "demo-skill"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /kept, because you changed it: scripts\/run\.sh/);
  assert.equal(readFileSync(userDir("demo-skill", "scripts", "run.sh"), "utf8"), "echo mine\n");
  assert.equal(readFileSync(userDir("demo-skill", "notes.md"), "utf8"), "mine\n");
  assert.equal(existsSync(userDir("demo-skill", "SKILL.md")), false);
  assert.equal(existsSync(userDir("demo-skill", SKILL_MARKER_FILE)), false, "without the marker the folder is the person's own from now on");
  assert.match((await skills(["remove", "never-installed"])).stdout, /never-installed\s+is not installed/);
});

test("--project installs into this repository's .claude/skills; a committed .claude that is a link is refused", async () => {
  let r = await skills(["install", "demo-skill", "--project"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const base = path.join(repo, ".claude", "skills", "demo-skill");
  assert.equal(readFileSync(path.join(base, "SKILL.md"), "utf8"), V1["SKILL.md"]);
  assert.equal(existsSync(userDir("demo-skill")), false);
  assert.deepEqual(fake.installs.get(DEVICE).map((i) => [i.name, i.scope]), [["demo-skill", "project"]]);
  r = await skills(["status"]);
  assert.match(r.stdout, /demo-skill\s+up to date\s+in this project/);
  // a marker a teammate committed for ANOTHER dashboard is not updated from this one
  const m = marker("demo-skill", base);
  writeFileSync(path.join(base, SKILL_MARKER_FILE), JSON.stringify({ ...m, library: "https://elsewhere.example" }));
  fake.skills.get("demo-skill").seq = 2; fake.skills.get("demo-skill").files["SKILL.md"] = "# two\n";
  r = await skills(["update", "--project"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /installed from another dashboard/);
  assert.equal(readFileSync(path.join(base, "SKILL.md"), "utf8"), V1["SKILL.md"]);

  const other = makeRepo(path.join(box.root, "linked"), box.env, { "README.md": "# linked\n" });
  const elsewhere = path.join(box.root, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(other, ".claude"));
  r = await runCli(["skills", "install", "demo-skill", "--project"], { env: box.env, cwd: other });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /\.claude\/skills.*symbolic link/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("list and the edges: the library with what is installed; a skill deleted from the library keeps its copy; a bad name never reaches the network; an unknown flag is an error", async () => {
  fake.skills.set("zeta", { description: "Second skill.\u001b[31m with an escape", seq: 3, label: "1.2.0", files: { "SKILL.md": "# zeta\n" } });
  await skills(["install", "demo-skill"]);
  fake.skills.get("demo-skill").seq = 2; fake.skills.get("demo-skill").label = "v2"; fake.skills.get("demo-skill").files["SKILL.md"] = "# two\n";
  let r = await skills([]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /demo-skill\s+v2 · .*installed for you, behind \(v1\)/);
  assert.match(r.stdout, /zeta\s+1\.2\.0/);
  assert.equal(r.stdout.includes("\u001b"), false, "text from the dashboard never puts an escape on the terminal");

  r = await skills(["install", "--all"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /demo-skill\s+v1 → v2/);
  assert.match(r.stdout, /zeta\s+installed 1\.2\.0/);

  fake.skills.get("zeta").deleted = true;
  r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /zeta\s+is not in the library any more/);
  assert.equal(readFileSync(userDir("zeta", "SKILL.md"), "utf8"), "# zeta\n");

  // never installed here, and not published (a skill waiting for the owner is "no such skill" to an
  // install): not "any more", which would tell the person who just pushed it that it was deleted
  r = await skills(["install", "waiting-skill"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /waiting-skill\s+is not a published skill in the library/);
  assert.match(r.stdout, /installed once the owner publishes it/);
  assert.doesNotMatch(r.stdout, /waiting-skill\s+is not in the library any more/);

  fake.reset();
  r = await skills(["install", "../evil"]);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /is not a skill name/);
  assert.equal(fake.requests.length, 0);
  assert.match((await skills(["install", "demo-skill", "--everything"])).stderr, /unknown option --everything/);
  assert.match((await skills(["frobnicate"])).stderr, /unknown: phd skills frobnicate/);
  assert.match((await runCli(["help"], { env: box.env, cwd: repo })).stdout, /phd skills install <name>/);
});

/** The files of an installed skill as the disk spells them, without phd's note. */
const spelled = (name) => readdirSync(userDir(name), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== SKILL_MARKER_FILE).map((e) => path.relative(userDir(name), path.join(e.parentPath, e.name)).split(path.sep).join("/")).sort();

test("two names that differ only in capital letters are one file: the plan of an update renames it, on every disk (#card1560)", () => {
  assert.deepEqual(namesPlan(["SKILL.md", "docs/Readme.md", "old.md"], ["SKILL.md", "docs/README.md", "new.md"]), { rename: [{ from: "docs/Readme.md", to: "docs/README.md" }], remove: ["old.md"] });
  assert.deepEqual(namesPlan(["Docs/a.md"], ["docs/a.md"]), { rename: [{ from: "Docs/a.md", to: "docs/a.md" }], remove: [] }, "a folder too");
  assert.deepEqual(namesPlan(["caf\u00e9.md"], ["CAFE\u0301.md"]), { rename: [{ from: "caf\u00e9.md", to: "CAFE\u0301.md" }], remove: [] }, "an accent written in two ways is the same letter");
  assert.deepEqual(namesPlan(["a.md"], ["a.md"]), { rename: [], remove: [] });
  assert.deepEqual(namesPlan([], ["a.md"]), { rename: [], remove: [] }, "a first install renames nothing");
});

test("a file the new version spells in other capital letters is renamed, with the same bytes or new ones; a file of the person's beside it stays (#card1560)", async () => {
  fake.skills.set("demo-skill", { seq: 1, label: "v1", files: { "SKILL.md": "# demo\n", "docs/Readme.md": "read me\n", "Topics/a.md": "a\n" } });
  await skills(["install", "demo-skill"]);
  writeTree(userDir("demo-skill"), { "docs/mine.md": "mine\n" });
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { "SKILL.md": "# demo\n", "docs/README.md": "read me\n", "topics/a.md": "a\n" } });
  fake.reset();
  let r = await skills(["update"]);
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /demo-skill\s+v1 → v2\s+.*2 files renamed/);
  assert.deepEqual(spelled("demo-skill"), ["SKILL.md", "docs/README.md", "docs/mine.md", "topics/a.md"]);
  assert.deepEqual(fileCalls(), [], "the bytes are here already");
  assert.deepEqual(Object.keys(marker("demo-skill").files).sort(), ["SKILL.md", "docs/README.md", "topics/a.md"]);
  assert.match((await skills(["update"])).stdout, /up to date v2/);

  fake.skills.set("demo-skill", { seq: 3, label: "v3", files: { "SKILL.md": "# demo\n", "docs/readme.md": "read me again\n", "topics/a.md": "a\n" } });
  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(spelled("demo-skill"), ["SKILL.md", "docs/mine.md", "docs/readme.md", "topics/a.md"]);
  assert.equal(readFileSync(userDir("demo-skill", "docs", "readme.md"), "utf8"), "read me again\n");

  // the person changed that file: it is their edit under either name, so nothing is touched
  writeTree(userDir("demo-skill"), { "docs/readme.md": "my words\n" });
  fake.skills.set("demo-skill", { seq: 4, label: "v4", files: { "SKILL.md": "# demo\n", "docs/README.md": "theirs\n", "topics/a.md": "a\n" } });
  r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /you changed files in it/);
  assert.equal(readFileSync(userDir("demo-skill", "docs", "readme.md"), "utf8"), "my words\n");
});

test("a new library file meets the person's own file whose name differs only in capital letters: theirs stays, and the answer says what to do (#card1560)", async () => {
  await skills(["install", "demo-skill"]);
  writeTree(userDir("demo-skill"), { "Notes.md": "my notes\n" });
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { ...V1, "notes.md": "the library's\n" } });
  let r = await skills(["update"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /it holds files of your own where library files would go/);
  assert.match(r.stdout, /Notes\.md/, "the name the person gave it");
  assert.match(r.stdout, /Rename them or move them out of the folder, then run this again/);
  assert.equal(readFileSync(userDir("demo-skill", "Notes.md"), "utf8"), "my notes\n");
  assert.equal(marker("demo-skill").seq, 1);

  writeTree(userDir("demo-skill"), { "Notes.md": "the library's\n" });
  r = await skills(["update"]);
  assert.equal(r.code, 0, r.stdout);
  assert.ok(spelled("demo-skill").includes("notes.md") && !spelled("demo-skill").includes("Notes.md"), "the very same bytes: one file, under the library's name");
});

test("a link in the place of a file that the library renames stops even --force before anything moves (#card1560)", async () => {
  fake.skills.set("demo-skill", { seq: 1, label: "v1", files: { "SKILL.md": "# demo\n", "Readme.md": "read me\n", "old.md": "old\n" } });
  await skills(["install", "demo-skill"]);
  unlinkSync(userDir("demo-skill", "Readme.md")); symlinkSync(path.join(box.root, "elsewhere.txt"), userDir("demo-skill", "Readme.md"));
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { "SKILL.md": "# demo, second\n", "README.md": "read me, second\n" } });
  assert.match((await skills(["update", "--force"])).stdout, /it holds a file that is a symbolic link .*\n\s+Readme\.md/, "named as it is spelled here");
  assert.deepEqual(readdirSync(userDir("demo-skill")).sort(), [SKILL_MARKER_FILE, "Readme.md", "SKILL.md", "old.md"], "nothing was removed or renamed");
  assert.equal(readFileSync(userDir("demo-skill", "SKILL.md"), "utf8"), "# demo\n");
});

/** Only a disk that knows capital letters can fail here; Skills.md says how to run this file on one. */
test("a file whose capital letters the person changed by hand stays that file: not missing, no second one beside it, and removed with the skill (#card1560)", async () => {
  fake.skills.set("demo-skill", { seq: 1, label: "v1", files: { "SKILL.md": "# demo\n", "guide.md": "the guide\n", "old.md": "old\n" } });
  await skills(["install", "demo-skill"]);
  renameSync(userDir("demo-skill", "guide.md"), userDir("demo-skill", "Guide.md")); renameSync(userDir("demo-skill", "old.md"), userDir("demo-skill", "Old.md"));
  assert.doesNotMatch((await skills(["status"])).stdout, /missing here/);
  await skills(["update"]);
  assert.equal(spelled("demo-skill").length, 3, "an update with nothing new writes nothing");

  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { "SKILL.md": "# demo, second\n", "guide.md": "the guide\n" } });
  for (const args of [["update", "--check"], ["update"]]) assert.match((await skills(args)).stdout, /v1 → v2 .* 1 file removed/);
  assert.deepEqual(spelled("demo-skill").map((p) => p.toLowerCase()).sort(), ["guide.md", "skill.md"]);
  renameSync(userDir("demo-skill", spelled("demo-skill").find((p) => /guide/i.test(p))), userDir("demo-skill", "GUIDE.md"));
  await skills(["remove", "demo-skill"]);
  assert.ok(!existsSync(userDir("demo-skill")), "and it goes with the skill");
});

test("an update that renames goes on beside a private folder nobody may read, and when the file to rename is deleted while it downloads (#card1560)", async () => {
  fake.skills.set("demo-skill", { seq: 1, label: "v1", files: { "SKILL.md": "# demo\n", "Readme.md": "read me\n" } });
  await skills(["install", "demo-skill"]);
  writeTree(userDir("demo-skill"), { "private/plan.txt": "mine\n" });
  chmodSync(userDir("demo-skill", "private"), 0o000);
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { "SKILL.md": "# demo, second\n", "README.md": "read me\n", "new.md": "new\n" } });
  fake.slowPaths.set("/api/skills/demo-skill/file", 500); fake.reset();
  const run = skills(["update"]);
  try {
    while (!fileCalls().length) await new Promise((r) => setTimeout(r, 10));
    unlinkSync(userDir("demo-skill", "Readme.md"));
  } finally { await run; fake.slowPaths.clear(); chmodSync(userDir("demo-skill", "private"), 0o755); }
  const r = await run;
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(marker("demo-skill").seq, 2);
  assert.deepEqual(spelled("demo-skill"), ["SKILL.md", "new.md", "private/plan.txt"]);
  await skills(["update"]);
  assert.equal(readFileSync(userDir("demo-skill", "README.md"), "utf8"), "read me\n", "the next update puts it back, under its new name");
});

test("an update reads nothing behind a link in the folder: links that lead round in a circle do not hold it up, and a folder nobody may read hides no name beside it (#card1560)", async () => {
  await skills(["install", "demo-skill"]);
  symlinkSync(".", userDir("demo-skill", "again")); symlinkSync(".", userDir("demo-skill", "once-more"));
  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { ...V1, "new.md": "new\n" } });
  let r = await skills(["update"], { timeoutMs: 8000 });
  assert.equal(r.code, 0, `ended after ${r.ms} ms\n${r.stdout}`);
  assert.equal(readFileSync(userDir("demo-skill", "new.md"), "utf8"), "new\n");

  writeTree(userDir("demo-skill"), { "Notes.md": "my notes\n", "private/plan.txt": "mine\n" });
  chmodSync(userDir("demo-skill", "private"), 0o000);
  fake.skills.set("demo-skill", { seq: 3, label: "v3", files: { ...V1, "new.md": "new\n", "notes.md": "the library's\n" } });
  try { r = await skills(["update"], { timeoutMs: 8000 }); } finally { chmodSync(userDir("demo-skill", "private"), 0o755); }
  assert.match(r.stdout, /files of your own where library files would go\n\s+Notes\.md/);
});

test("a file that a version sent from here leaves out is not put back by an update, and is called neither missing nor damaged, until the owner has decided (#card1560)", async () => {
  const out = "references/guide.md", { [out]: _, ...left } = V1, lost = () => !existsSync(userDir("demo-skill", ...out.split("/")));
  /** A new install, the file deleted, and the version without it sent from here: it waits as v3. */
  const takeOut = async () => {
    await skills(["remove", "demo-skill", "--force"]); fake.pending.clear(); fake.history.clear();
    fake.skills.set("demo-skill", { seq: 1, label: "v1", files: { ...V1 } });
    await skills(["install", "demo-skill"]);
    unlinkSync(userDir("demo-skill", ...out.split("/")));
    fake.arrive("demo-skill", { seq: 3, label: "v3", files: left });
    const digest = manifestDigest("demo-skill", Object.entries(left).map(([p, text]) => ({ path: p, size: Buffer.byteLength(text), sha256: sha(text) })));
    rememberSent(box.env, userDir("demo-skill"), { library: fake.url, name: "demo-skill", digest, label: "v3", seq: 3, brought: [], dropped: [out] });
  };
  await takeOut();
  let r = await skills(["update"]);
  assert.match(r.stdout, /up to date v1/);
  assert.ok(lost());
  r = await skills(["status"]);
  assert.match(r.stdout, /taken out of the skill here, and not decided yet: references\/guide\.md\n\s+have it back: phd skills update demo-skill --force/);
  assert.doesNotMatch(r.stdout, /the next update puts/);
  writeFileSync(userDir("demo-skill", "SKILL.md"), "# mine\n");
  assert.doesNotMatch((await skills(["status"])).stdout, /--force/, "it would replace the person's edit as well");
  writeFileSync(userDir("demo-skill", "SKILL.md"), V1["SKILL.md"]);

  fake.skills.set("demo-skill", { seq: 2, label: "v2", files: { ...V1, "SKILL.md": "# second\n" } });       // somebody else's version comes first
  r = await skills(["update"]);
  assert.equal(marker("demo-skill").seq, 2);
  assert.ok(lost(), "the removal still waits");

  fake.skills.set("demo-skill", { seq: 4, label: "v4", files: { ...V1, "SKILL.md": "# fourth\n" } });       // the owner chose another one, after it
  await skills(["update"]);
  assert.equal(readFileSync(userDir("demo-skill", ...out.split("/")), "utf8"), V1[out]);

  await takeOut();
  await skills(["update", "demo-skill", "--force"]);
  assert.equal(readFileSync(userDir("demo-skill", ...out.split("/")), "utf8"), V1[out], "--force takes the library's files: all of them");

  await takeOut(); fake.reject("demo-skill");                                                              // turned down
  assert.match((await skills(["status"])).stdout, /missing here \(the next update puts it back\): references\/guide\.md/);
  await skills(["update"]);
  assert.equal(readFileSync(userDir("demo-skill", ...out.split("/")), "utf8"), V1[out], "as the line before says");

  await takeOut(); fake.publish("demo-skill");                                                             // published
  r = await skills(["status"]);
  assert.match(r.stdout, /behind: v1 → v3/);
  assert.doesNotMatch(r.stdout, /not decided yet|the next update puts/, "decided, and it does not come back");
  await skills(["update"]);
  assert.ok(lost());

  fake.reset(); await skills(["update"]); await skills(["status"]);
  assert.equal(fake.calls("/api/skills/demo-skill", "GET").length, 0, "with nothing taken out, nobody asks what became of it");
});
