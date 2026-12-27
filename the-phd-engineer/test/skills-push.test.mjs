/**
 * `phd skills push <folder>` — a skill folder on this machine becomes a version in the library.
 *
 * Run as a person runs it (`phd skills push …`), over real HTTP against the fake dashboard, whose
 * upload routes are written from the dashboard's own `src/lib/skills/uploads.ts`. What is proven:
 *
 *  - what is SENT: only the files the library does not hold; large files in exact parts; nothing
 *    behind a symbolic link; nothing a real disk carries that is not the skill (`.git`, `.env`, …);
 *  - what is NEVER sent: this machine's token to a signed (bucket) address, a file the dashboard
 *    asks for that is not part of the push, anything at all when the folder is not a skill;
 *  - what the person is TOLD: published, or waiting for a person's look — never the wrong one.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { ingestSkip } from "../lib/skillPaths.mjs";
import { skillMdProblems } from "../lib/skillsPush.mjs";
import { cleanup, PACKAGE_ROOT, runCli, sandbox, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

const vectors = JSON.parse(readFileSync(path.resolve(PACKAGE_ROOT, "..", "the-phd-engineer-project-dashboard", "test", "fixtures", "skill-contract.json"), "utf8"));
const DEVICE = "dev_dddddddddddddddddddddddd";
const SKILL_MD = "---\nname: field-notes\ndescription: Notes from the field.\n---\n# Field notes\n";
const sha = (v) => createHash("sha256").update(v).digest("hex");

let fake, box, folder;
const push = (args = [], opts = {}) => runCli(["skills", "push", ...args], { env: box.env, cwd: box.root, ...opts });
const puts = () => fake.requests.filter((q) => q.method === "PUT" && q.path.includes("/blobs/"));
const starts = () => fake.calls("/api/skills/uploads", "POST");
/** A folder that is a skill: SKILL.md, two small files, an empty one. */
const BASE = { "SKILL.md": SKILL_MD, "references/guide.md": "the guide\n", "scripts/run.sh": "echo run\n", "empty.txt": "" };

before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox();
  fake.reset(); fake.devices.clear(); fake.skills.clear(); fake.pending.clear(); fake.history.clear(); fake.uploads.clear(); fake.bucketPuts.length = 0; fake.failNext.length = 0;
  fake.partBytes = 8_000_000; fake.directUpload = false; fake.signedUrl = null; fake.bucketFails = 0; fake.dropOnce.clear(); fake.extraMissing = []; fake.pushPublishes = false; fake.pushFlags = [];
  fake.devices.set(DEVICE, { id: DEVICE, name: "desk", paths: {}, token: TEST_TOKEN });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: DEVICE, deviceName: "desk" }, box.env);
  folder = path.join(box.root, "work", "field-notes");
  writeTree(folder, BASE);
});

test("what is left out of a folder: every vector the dashboard skips, this copy skips for the same reason", () => {
  assert.ok(vectors.ingest.length >= 12);
  for (const v of vectors.ingest) assert.equal(ingestSkip(v.in), v.skip, v.in);
});

test("SKILL.md: refused before a push sends anything exactly when the dashboard would refuse it, in its words (the dashboard's vectors)", () => {
  assert.ok(vectors.skillMd.length >= 10);
  for (const v of vectors.skillMd) {
    const md = v.fill ? v.md.replace("<FILL>", v.fill[0].repeat(v.fill[1])) : v.md;
    const want = v.agentDefers ? [] : v.reasons;          // front matter this reader cannot read: the dashboard decides
    assert.deepEqual(skillMdProblems({ name: v.name, skillMd: md, size: Buffer.byteLength(md) }), want, `${JSON.stringify(v.md.slice(0, 80))}${v.note ? ` — ${v.note}` : ""}`);
  }
});

test("push: the folder becomes an update request that WAITS for the owner; the name comes from SKILL.md; every byte arrives; the empty file is never sent", async () => {
  const r = await push([folder, "--note", "first cut"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /field-notes/);
  assert.match(r.stdout, /4 files/);
  assert.match(r.stdout, /Sent v1/);
  assert.match(r.stdout, /It is an update request now\. The owner opens .*Skills.* on the dashboard and publishes it there\./);
  assert.doesNotMatch(r.stdout, /Published/, "a token's push is never called live");

  const start = starts()[0].body;
  assert.equal(start.name, "field-notes");
  assert.equal(start.note, "first cut");
  assert.deepEqual(start.files.map((f) => f.path).sort(), Object.keys(BASE).sort());
  assert.equal(puts().length, 3, "three files with bytes; the empty one needs no request");
  assert.ok(puts().every((q) => q.type === "application/octet-stream" && q.auth === `Bearer ${TEST_TOKEN}` && q.query.part === undefined));

  const waiting = fake.pending.get("field-notes");
  for (const [p, text] of Object.entries(BASE)) assert.equal(waiting.files[p].toString("utf8"), text, p);
  assert.equal(fake.skills.has("field-notes"), false, "nothing is published by a push");
});

test("a second push sends only what changed; a push of exactly the published folder sends nothing at all", async () => {
  fake.pushPublishes = true;                       // as when the owner published the first version
  assert.equal((await push([folder])).code, 0);
  assert.equal(puts().length, 3);
  fake.reset();

  const same = await push([folder]);
  assert.equal(same.code, 0, same.stderr);
  assert.match(same.stdout, /already holds exactly this folder/);
  assert.equal(puts().length, 0);
  assert.equal(fake.requests.filter((q) => q.path.endsWith("/commit")).length, 0, "no session was opened for nothing");
  fake.reset();

  writeFileSync(path.join(folder, "references", "guide.md"), "the guide, second edition\n");
  const changed = await push([folder]);
  assert.equal(changed.code, 0, changed.stderr);
  assert.equal(puts().length, 1, "one changed file → one file sent");
  assert.ok(puts()[0].path.endsWith(sha("the guide, second edition\n")));
  assert.match(changed.stdout, /Published v2/);
  assert.match(changed.stdout, /1 file sent/);
  assert.match(changed.stdout, /already in the library/);
  assert.equal(fake.skills.get("field-notes").files["references/guide.md"].toString(), "the guide, second edition\n");
});

test("a large file goes in exact parts, numbered from 1, and arrives byte for byte", async () => {
  fake.partBytes = 1_000_000;
  const big = randomBytes(2_500_000);
  writeFileSync(path.join(folder, "data.bin"), big);
  const r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  const parts = puts().filter((q) => q.path.endsWith(sha(big)));
  assert.deepEqual(parts.map((q) => [q.query.part, q.size]), [["1", 1_000_000], ["2", 1_000_000], ["3", 500_000]]);
  assert.ok(fake.pending.get("field-notes").files["data.bin"].equals(big));
  assert.ok(puts().filter((q) => !q.path.endsWith(sha(big))).every((q) => q.query.part === undefined), "a file that fits one part is one plain request");
});

test("what a real disk carries is left out and named: git data, packages, .env, system files — and a symbolic link is never followed", async () => {
  const secretPieces = ["TOP", "SECRET", "42"];
  const outside = path.join(box.root, "outside.txt");
  writeFileSync(outside, secretPieces.join("-"));
  writeTree(folder, {
    ".git/HEAD": "ref: refs/heads/main\n", "node_modules/x/index.js": "module.exports = 1\n", ".env": "KEY=value\n", ".env.local": "KEY=value\n",
    ".DS_Store": "x", "scripts/__pycache__/a.pyc": "x", ".phd-skill.json": "{}", ".gitignore": "node_modules\n",
  });
  symlinkSync(outside, path.join(folder, "linked.txt"));
  mkdirSync(path.join(box.root, "elsewhere"));
  writeFileSync(path.join(box.root, "elsewhere", "inner.md"), "inner\n");
  symlinkSync(path.join(box.root, "elsewhere"), path.join(folder, "linked-dir"));

  const r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  const sent = starts()[0].body.files.map((f) => f.path).sort();
  assert.deepEqual(sent, [".gitignore", ...Object.keys(BASE)].sort(), ".gitignore is an ordinary file; nothing else was added");
  for (const why of ["git data", "installed packages", "environment file", "system file", "symbolic link"]) assert.match(r.stdout, new RegExp(why), why);
  assert.doesNotMatch(r.stdout, /phd-skill|install marker/, "phd's own note is left out without a word");
  assert.match(r.stdout, /linked\.txt/);
  assert.match(r.stdout, /linked-dir/);
  const wire = JSON.stringify(fake.requests.map((q) => q.body));
  assert.equal(wire.includes(sha(secretPieces.join("-"))), false, "the link's target was not even hashed into the list");
  assert.equal(Object.keys(fake.pending.get("field-notes").files).some((p) => p.startsWith("linked")), false);
});

test("a signed address gets the file and ONLY the file: no bearer, no cookie, the exact length, the headers the dashboard named", async () => {
  fake.partBytes = 1_000_000; fake.directUpload = true;
  const big = randomBytes(1_800_000);
  writeFileSync(path.join(folder, "model.bin"), big);
  const r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fake.bucketPuts.length, 1);
  const put = fake.bucketPuts[0];
  assert.equal(put.auth, null, "this machine's token never leaves for another address");
  assert.equal(put.cookie, null);
  assert.equal(put.headers["content-length"], String(big.length));
  assert.equal(put.headers["content-type"], "application/octet-stream");
  assert.equal(put.headers["x-goog-content-length-range"], `${big.length},${big.length}`);
  assert.equal(put.size, big.length);
  assert.equal(puts().some((q) => q.path.endsWith(sha(big))), false, "it did not also go through the app");
  assert.equal(puts().length, 3, "the small files went through the app");
  assert.ok(fake.pending.get("field-notes").files["model.bin"].equals(big));
});

test("when the bucket refuses the signed address, the file goes through the app in parts and the push still lands", async () => {
  fake.partBytes = 1_000_000; fake.directUpload = true; fake.bucketFails = 1;
  const big = randomBytes(1_800_000);
  writeFileSync(path.join(folder, "model.bin"), big);
  const r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fake.bucketPuts.length, 1);
  assert.deepEqual(puts().filter((q) => q.path.endsWith(sha(big))).map((q) => q.query.part), ["1", "2"]);
  assert.ok(fake.pending.get("field-notes").files["model.bin"].equals(big));
});

test("a dishonest answer: an address that is not http(s), or carries a login, is not used; a file that is not part of the push is never sent", async () => {
  fake.partBytes = 1_000_000; fake.directUpload = true;
  const big = randomBytes(1_200_000);
  writeFileSync(path.join(folder, "model.bin"), big);
  const outside = path.join(box.root, "id_key");
  writeFileSync(outside, "private\n");
  for (const bad of ["file:///etc/hosts", "ftp://127.0.0.1/x", `http://user:pw@127.0.0.1:${fake.port}/__bucket/aaaaaaaaaaaa/${sha(big)}`, "not a url"]) {
    fake.reset(); fake.pending.clear(); fake.history.clear(); fake.uploads.clear(); fake.bucketPuts.length = 0;
    fake.signedUrl = () => bad;
    fake.extraMissing = [{ sha256: sha("private\n"), size: 8 }, { sha256: "nope", size: 1 }, null];
    const r = await push([folder]);
    assert.equal(r.code, 0, `${bad}: ${r.stderr}`);
    assert.equal(fake.bucketPuts.length, 0, bad);
    assert.deepEqual(puts().filter((q) => q.path.endsWith(sha(big))).map((q) => q.query.part), ["1", "2"], bad);
    assert.equal(puts().some((q) => q.path.endsWith(sha("private\n"))), false, "only files of this push are ever sent");
    assert.equal(puts().length, 5, "three small files and two parts — nothing else");
  }
});

test("a file that did not arrive: the dashboard names it, it is sent once more, and the second commit lands", async () => {
  fake.dropOnce.add(sha("the guide\n"));
  const r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(puts().filter((q) => q.path.endsWith(sha("the guide\n"))).length, 2, "sent, lost, sent again");
  assert.equal(fake.requests.filter((q) => q.path.endsWith("/commit")).length, 2);
  assert.equal(fake.pending.get("field-notes").files["references/guide.md"].toString(), "the guide\n");
});

test("a hiccup on one file (503) is tried once more; a second one ends the push, gives the session up, and nothing is left waiting", async () => {
  fake.failNext.push({ match: /^PUT \/api\/skills\/uploads\/.+\/blobs\//, status: 503, times: 1 });
  const once = await push([folder]);
  assert.equal(once.code, 0, once.stderr);
  assert.ok(fake.pending.has("field-notes"));

  fake.reset(); fake.pending.clear(); fake.history.clear(); fake.uploads.clear();
  fake.failNext.push({ match: /^PUT \/api\/skills\/uploads\/.+\/blobs\//, status: 503, times: 2 });
  const twice = await push([folder]);
  assert.equal(twice.code, 1);
  assert.equal(fake.pending.has("field-notes"), false);
  assert.equal(fake.requests.filter((q) => q.method === "DELETE" && /^\/api\/skills\/uploads\/[\w-]+$/.test(q.path)).length, 1, "the staged files are given up, not left behind");
  assert.ok([...fake.uploads.values()].every((u) => u.givenUp));
});

test("the dashboard's refusal is shown in its own words, and a file that changed while it was sent says so", async () => {
  fake.failNext.push({ match: /^POST \/api\/skills\/uploads\/.+\/commit$/, status: 422, body: { error: "SKILL.md needs a description of at most 1024 characters.", code: "bad_skill" }, times: 1 });
  const refused = await push([folder]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /SKILL\.md needs a description of at most 1024 characters\./);

  // The shape the dashboard really sends for a SKILL.md it refuses (src/lib/skills/service.ts,
  // `skill_content`): one sentence that points at `reasons`, and every reason in that list. Each
  // reason is printed, and text from the dashboard never puts an escape on the terminal.
  fake.reset(); fake.uploads.clear();
  fake.failNext.push({ match: /^POST \/api\/skills\/uploads\/.+\/commit$/, status: 422, times: 1, body: {
    error: "SKILL.md was not accepted. The reasons say what to change.", code: "skill_content",
    reasons: ["The description is 1,148 characters; it can be at most 1,024.", "The description cannot contain XML or HTML tags\u001b[31m (anything like <this>)."],
  } });
  const reasons = await push([folder]);
  assert.equal(reasons.code, 1);
  assert.match(reasons.stderr, /SKILL\.md was not accepted\. The reasons say what to change\./);
  assert.match(reasons.stderr, /- The description is 1,148 characters; it can be at most 1,024\./);
  assert.match(reasons.stderr, /- The description cannot contain XML or HTML tags/);
  assert.equal(reasons.stderr.includes("\u001b"), false);

  fake.reset(); fake.uploads.clear();
  fake.failNext.push({ match: /^PUT \/api\/skills\/uploads\/.+\/blobs\//, status: 400, body: { error: "A file arrived damaged.", code: "sha_mismatch", path: "scripts/run.sh" }, times: 1 });
  const moved = await push([folder]);
  assert.equal(moved.code, 1);
  assert.match(moved.stderr, /changed while it was being sent/);
});

test("refused BEFORE anything is sent: no SKILL.md, a name the library will not take, two names that differ only in capitals, a bad --name, a missing folder, a file", async () => {
  const none = path.join(box.root, "plain");
  writeTree(none, { "README.md": "# not a skill\n" });
  const odd = path.join(box.root, "odd");
  writeTree(odd, { "SKILL.md": SKILL_MD, "notes\\draft.md": "x\n" });
  const twins = path.join(box.root, "twins");
  writeTree(twins, { "SKILL.md": SKILL_MD, "Guide.md": "a\n", "guide.md": "b\n" });
  // >>> A Mac's disk keeps ONE of the two (it ignores letter case), so there a folder can never hold
  // twins and the case below cannot be made. The refusal is for a folder from a disk that keeps both.
  const diskKeepsTwins = readdirSync(twins).length === 3;
  // a SKILL.md the dashboard would refuse at the commit, after every file had arrived (its own words)
  const md = (name, description) => `---\nname: ${name}\n${description === null ? "" : `description: ${description}\n`}---\n# T\n`;
  const skillMdCase = (dir, text) => { const p = path.join(box.root, dir); writeTree(p, { "SKILL.md": text, "references/big.md": "x".repeat(4096) }); return p; };
  const long = skillMdCase("long", md("long", "ü".repeat(1025)));          // code points, not bytes: 1,025 is one too many
  const tagged = skillMdCase("tagged", md("tagged", "Use it for <b>bold</b> work."));
  const bare = skillMdCase("bare", md("bare", null));
  const huge = skillMdCase("huge", md("huge", "Big.") + "y".repeat(128_001));

  const cases = [
    [[long], /SKILL\.md would not be accepted, so nothing was sent[\s\S]*- The description is 1,025 characters; it can be at most 1,024\./],
    [[tagged], /- The description cannot contain XML or HTML tags/],
    [[bare], /- The front matter needs a `description:`/],
    [[huge], /- SKILL\.md is 129 KB; it can be at most 128 KB/],
    [[folder, "--name", "other-name"], /- The front matter says `name: field-notes`, but this skill is "other-name"\. They must be the same\./],
    [[long, "--check"], /The description is 1,025 characters/],
    [[none], /no SKILL\.md at the top/],
    [[odd], /does not take these file names[\s\S]*notes\\draft\.md/],
    ...(diskKeepsTwins ? [[[twins], /differ only in capital letters[\s\S]*Guide\.md[\s\S]*guide\.md/]] : []),
    [[folder, "--name", "Field_Notes"], /--name is not a skill name/],
    [[path.join(box.root, "nowhere")], /does not exist/],
    [[path.join(folder, "SKILL.md")], /a file, not a folder/],
    [[], /name ONE folder/],
    [[folder, none], /name ONE folder/],
    [[folder, "--note", "x".repeat(201)], /--note is one short line/],
  ];
  for (const [args, said] of cases) {
    const r = await push(args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, said, args.join(" "));
  }
  assert.equal(fake.requests.length, 0, "not one request left this machine");
});

test("--check shows what would go and sends nothing, signed in or not; --name and the folder's own name are the fallbacks for a SKILL.md without one", async () => {
  saveConfig({ token: null }, box.env);
  const r = await push([folder, "--check"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /field-notes/);
  assert.match(r.stdout, /Nothing was sent/);
  assert.equal(fake.requests.length, 0);

  const bare = path.join(box.root, "my-notes");
  writeTree(bare, { "SKILL.md": "# no front matter\n" });
  assert.match((await push([bare, "--check"])).stdout, /my-notes/);
  assert.match((await push([bare, "--check", "--name", "other-name"])).stdout, /other-name/);

  // Only what the DASHBOARD refuses is refused here. It takes these, so the push must too:
  //   1,024 characters exactly (counted as characters, though "ü" is two bytes); a `>` that is no tag;
  //   a nested `hooks:` this reader cannot read (the dashboard's reader keeps it, and decides).
  const ok = [
    ["edge", `---\nname: edge\ndescription: ${"ü".repeat(1024)}\n---\n# Edge\n`],
    ["arrow", "---\nname: arrow\ndescription: Use it when a > b, and for x < y.\n---\n# Arrow\n"],
    ["hooked", "---\nname: hooked\ndescription: Has hooks.\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\n# Hooked\n"],
  ];
  for (const [name, text] of ok) {
    const p = path.join(box.root, name);
    writeTree(p, { "SKILL.md": text });
    const r = await push([p, "--check"]);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.match(r.stdout, /Nothing was sent/, name);
  }

  const signedOut = await push([folder]);
  assert.equal(signedOut.code, 1, "sending needs a sign-in");
  assert.equal(starts().length, 0);
});

/* ── the folder of a small install (#card1560) ──────────────────────────────────────────────── */

const BIG = "x y ".repeat(75_000);          // more than 256 KB: a small install leaves it in the cloud
const waiting = () => Object.fromEntries(Object.entries(fake.pending.get("field-notes")?.files ?? {}).map(([p, b]) => [p, b.toString("utf8")]));
const publishV = (seq, files) => { fake.arrive("field-notes", { seq, label: `v${seq}`, files: { ...files } }); fake.publish("field-notes"); };
/** What `phd skills sync` prints after "keep yours:", run as it stands. */
const keepYours = (r, ...more) => push([/keep yours:\s+phd skills push (\S+)/.exec(r.stdout)[1], ...more]);
async function smallInstall() {
  const HEAVY = { "SKILL.md": SKILL_MD, "references/guide.md": "the guide\n", "data/big.txt": BIG };
  publishV(1, HEAVY);
  box.env.CLAUDE_CONFIG_DIR = path.join(box.root, "claude");
  assert.equal((await runCli(["skills", "install", "field-notes", "--lite"], { env: box.env, cwd: box.root })).code, 0);
  return { HEAVY, dir: path.join(box.root, "claude", "skills", "field-notes"), sync: (...a) => runCli(["skills", "sync", "field-notes", ...a], { env: box.env, cwd: box.root }) };
}

test("the folder of a small install: the large files left in the cloud stay in the skill, nothing travels for them, and it is said; so 'keep yours' loses none", async () => {
  const { HEAVY, dir, sync } = await smallInstall();
  writeTree(dir, { "references/guide.md": "mine\n" });
  publishV(2, { ...HEAVY, "references/guide.md": "theirs\n" });
  const both = await sync();
  assert.match(both.stdout, /the whole folder, also files only here, becomes a new version/);
  const r = await keepYours(both);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /1 large file stays in the skill, though not in this folder: data\/big\.txt/);
  assert.deepEqual(waiting(), { ...HEAVY, "references/guide.md": "mine\n" });
  assert.ok(!puts().some((q) => q.path.includes(sha(BIG))));

  // the way on was taken, so the next sync does not advise it again
  let next = await sync();
  assert.equal(next.code, 0, next.stdout);
  assert.match(next.stdout, /sent already v3\. It waits for the owner/);
  fake.reject("field-notes");
  next = await sync();
  assert.match(next.stdout, /exactly these files as v3, and the owner did not choose them\. v2 is in use/);
});

test("the install note is gone: the push names the large files that would leave the skill and stops; --keep and --delete each do what they say", async () => {
  const { HEAVY, dir, sync } = await smallInstall();
  rmSync(path.join(dir, ".phd-skill.json"));
  writeTree(dir, { "SKILL.md": SKILL_MD + "more\n" });
  fake.reset();
  let r = await keepYours(await sync());
  assert.equal(r.code, 1);
  assert.match(r.stderr, /these large files of the published skill are not in that folder.*Nothing was sent/s);
  assert.match(r.stderr, /data\/big\.txt/);
  assert.match(r.stderr, /To keep them in the skill, add --keep\. To take them out of it, add --delete/);
  assert.equal(starts().length, 0);

  r = await push([dir, "--keep"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(waiting(), { ...HEAVY, "SKILL.md": SKILL_MD + "more\n" });
  r = await push([dir, "--delete"]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!("data/big.txt" in waiting()));
  assert.match(r.stdout, /not in this folder, so this version is without: data\/big\.txt/);
  assert.match((await push([dir, "--keep", "--delete"])).stderr, /choose --keep or --delete, not both/);
});

test("a published file that is not in the folder leaves the skill with a push, and is named; the next sync knows it as this folder's removal", async () => {
  publishV(1, { ...BASE, "old.md": "old\n" });
  box.env.CLAUDE_CONFIG_DIR = path.join(box.root, "claude");
  const sync = (...a) => runCli(["skills", "sync", "field-notes", ...a], { env: box.env, cwd: box.root }), dir = path.join(box.root, "claude", "skills", "field-notes");
  await sync(); rmSync(path.join(dir, "old.md"));
  const r = await push([dir]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /not in this folder, so this version is without: old\.md/);
  assert.ok(!("old.md" in waiting()));
  assert.match((await sync()).stdout, /sent already v2\. It waits for the owner/);
  assert.ok(!readdirSync(dir).includes("old.md"), "not put back while that version waits");
});

test("a file that looks like a key is not pushed before the person says so; one the skill has already is no question (#card1580)", async () => {
  writeTree(folder, { "id_ed25519": "key\n" });
  let r = await push([folder, "--check"]);
  assert.match(r.stdout, /a key or password may be in: id_ed25519\s+a new or changed one goes only with --add/);
  r = await push([folder]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /a key or password may be in these files, so nothing was sent\s+id_ed25519\s+Move them out of that folder, or run this again with --add/);
  assert.equal(starts().length + puts().length, 0);
  r = await push([folder, "--add"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(waiting()["id_ed25519"], "key\n");

  fake.publish("field-notes"); fake.reset();
  writeTree(folder, { "references/guide.md": "the guide, second\n" });
  r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  writeTree(folder, { "id_ed25519": "another key\n" });
  assert.equal((await push([folder])).code, 1, "its new text is a new question");
});

test("sent is what the dashboard confirms: an empty answer to the last step is no success (#card1561)", async () => {
  fake.failNext.push({ match: /POST .*\/commit/, status: 200, body: {}, times: 1 });
  let r = await push([folder]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the dashboard did not confirm the new version, so it may not have arrived/);
  assert.match(r.stderr, /Send it again: what has arrived is not sent twice/);
  assert.doesNotMatch(r.stdout, /Sent v/);
  r = await push([folder]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Sent v1/);
});
