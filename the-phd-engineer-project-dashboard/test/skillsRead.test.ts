import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Reading a skill: the bounded reads Claude uses ("call when required"), and the visibility rule
  on every one of them.

  >>> WHY: these answers go into a model's context, so each has a ceiling, and a caller with read
  permission must not be able to reach a version nobody published through ANY of them.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-read-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-reads";
delete process.env.PHD_GCS_BUCKET;

const { resetStores } = await import("../src/lib/store");
const { SkillError, SKILL_LIMITS } = await import("../src/lib/skills/contract");
const ingest = await import("../src/lib/skills/ingest");
const read = await import("../src/lib/skills/read");
const { writeZip, listZip, readZipEntry } = await import("../src/lib/skills/zip");
const { deflateRaw, inflateRaw } = await import("../src/lib/skills/zipNode");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const YOU = { by: "you" as const, name: "Asha", userId: "u_owner", owner: true };
const AI = { by: "ai" as const, name: "ci key", userId: "u_member", owner: false };
const WRITER = { canWrite: true };
const READER = { canWrite: false };
const md = (name: string, body = "Follow the steps.") => `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n---\n# ${name}\n\n${body}\n`;
const zipOf = (files: Record<string, string | Buffer>) =>
  Buffer.from(writeZip(Object.entries(files).map(([name, c]) => ({ name, data: Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8") })), deflateRaw));

async function refuses(fn: () => Promise<unknown>, code: string) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof SkillError, `expected a SkillError, got ${String(e)}`);
    assert.equal(e.code, code);
    return true;
  });
}

const LINES = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}: ${i % 100 === 41 ? "the needle is here" : "nothing to see"}`);

test("setup: a published skill, then a token's proposal on top of it", async () => {
  const v1 = await ingest.importZip({ who: YOU, bytes: zipOf({
    "SKILL.md": md("reader"),
    "reference/long.md": LINES.join("\n") + "\n",
    "reference/no-newline.txt": "first\r\nsecond\r\nlast without newline",
    "reference/wide.txt": `short\n${"é".repeat(70_000)}\nafter\n`,
    "scripts/tool.py": "import os\nNEEDLE = 1\n",
    "assets/blob.bin": Buffer.alloc(3000, 5),
    "empty.md": "",
  }) });
  assert.equal(v1.published, true);
  const v2 = await ingest.putText("reader", { files: [{ path: "reference/secret-plan.md", content: "only in the proposal: needle\n" }], remove: ["scripts/tool.py"] }, AI);
  assert.equal(v2.published, false);
});

test("the file list carries the digest; a reader never gets the proposal's", async () => {
  const pub = await read.skillManifest("reader", undefined, READER);
  assert.equal(pub.seq, 1);
  assert.equal(pub.manifest.files.length, 7);
  assert.match(pub.digest, /^[0-9a-f]{64}$/);
  await refuses(() => read.skillManifest("reader", 2, READER), "no_version");
  const prop = await read.skillManifest("reader", 2, WRITER);
  assert.ok(prop.manifest.files.some((f) => f.path === "reference/secret-plan.md"));
  assert.notEqual(prop.digest, pub.digest);

  const f = await read.findFile("reader", "assets/blob.bin", undefined, READER);
  assert.equal(f.file.size, 3000);
  assert.match(f.key ?? "", /^skills\/blobs\/[0-9a-f]{2}\/[0-9a-f]{64}$/);
  assert.equal((await read.findFile("reader", "empty.md", undefined, READER)).key, null);
  await refuses(() => read.findFile("reader", "reference/secret-plan.md", undefined, READER), "not_found");
  await refuses(() => read.findFile("reader", "reference/secret-plan.md", 2, READER), "no_version");
  await refuses(() => read.findFile("reader", "../../etc/passwd", undefined, READER), "bad_path");
  await refuses(() => read.findFile("nope", "SKILL.md", undefined, READER), "not_found");
});

test("text is read by line, in bounded pieces, and a large file is continued by byte offset", async () => {
  const a = await read.readSkillText("reader", "reference/long.md", {}, READER);
  assert.equal(a.startLine, 1);
  assert.equal(a.endLine, SKILL_LIMITS.readLinesDefault);
  assert.equal(a.totalLines, null, "the file was not read to its end");
  assert.equal(a.text.split("\n")[0], LINES[0]);
  assert.ok(a.nextOffset && a.nextOffset > 0);

  // Carry on where it stopped: same lines as asking by number, without scanning from the start.
  const b = await read.readSkillText("reader", "reference/long.md", { offset: a.nextOffset!, startLine: a.endLine + 1, lines: 5 }, READER);
  assert.deepEqual(b.text.split("\n"), LINES.slice(400, 405));
  assert.deepEqual([b.startLine, b.endLine], [401, 405]);
  const c = await read.readSkillText("reader", "reference/long.md", { startLine: 401, lines: 5 }, READER);
  assert.equal(c.text, b.text);
  assert.equal(c.nextOffset, b.nextOffset);

  // The end of the file: the total is known and there is nothing to continue.
  const end = await read.readSkillText("reader", "reference/long.md", { startLine: 990, lines: 2000 }, READER);
  assert.deepEqual([end.startLine, end.endLine, end.totalLines, end.nextOffset], [990, 1000, 1000, null]);
  const past = await read.readSkillText("reader", "reference/long.md", { startLine: 5000 }, READER);
  assert.deepEqual([past.text, past.totalLines, past.nextOffset], ["", 1000, null]);
  assert.ok((await read.readSkillText("reader", "reference/long.md", { lines: 99_999 }, READER)).endLine <= SKILL_LIMITS.readLinesMax);

  // CRLF endings and a last line with no newline.
  const n = await read.readSkillText("reader", "reference/no-newline.txt", {}, READER);
  assert.equal(n.text, "first\nsecond\nlast without newline");
  assert.equal(n.totalLines, 3);

  // One enormous line cannot blow the character ceiling; the read continues after it.
  const w = await read.readSkillText("reader", "reference/wide.txt", {}, READER);
  assert.ok(w.text.length <= SKILL_LIMITS.readChars + 40);
  assert.match(w.text, /… \[line cut\]$/);
  assert.equal(w.endLine, 2);
  const rest = await read.readSkillText("reader", "reference/wide.txt", { offset: w.nextOffset!, startLine: 3 }, READER);
  assert.equal(rest.text, "after");

  const e = await read.readSkillText("reader", "empty.md", {}, READER);
  assert.deepEqual([e.text, e.totalLines, e.endLine], ["", 0, 0]);
  await refuses(() => read.readSkillText("reader", "assets/blob.bin", {}, READER), "not_text");
  await refuses(() => read.readSkillText("reader", "reference/secret-plan.md", {}, READER), "not_found");
  assert.match((await read.readSkillText("reader", "reference/secret-plan.md", { seq: 2 }, WRITER)).text, /only in the proposal/);
});

test("search finds lines, honours a path pattern, has ceilings, and stays inside the published version", async () => {
  const all = await read.searchSkill("reader", { q: "NEEDLE" }, READER);
  assert.equal(all.hits.length, 11, "ten lines in long.md and one in tool.py — case-insensitive");
  assert.deepEqual(all.hits[0], { path: "reference/long.md", line: 42, text: LINES[41] });
  assert.ok(!all.hits.some((h) => h.path === "reference/secret-plan.md"), "the proposal is not searched for a reader");
  assert.equal(all.skipped, 1, "the binary file is left out and counted");
  assert.equal(all.truncated, false);

  assert.deepEqual((await read.searchSkill("reader", { q: "needle", glob: "scripts/*.py" }, READER)).hits.map((h) => h.path), ["scripts/tool.py"]);
  assert.equal((await read.searchSkill("reader", { q: "needle", glob: "**/*.md" }, READER)).hits.length, 10);
  assert.equal((await read.searchSkill("reader", { q: "needle", glob: "*.md" }, READER)).hits.length, 0, "* does not cross a folder");
  // A pattern full of regex characters is taken literally, not run as one.
  assert.equal((await read.searchSkill("reader", { q: "needle", glob: "(a+)+$" }, READER)).hits.length, 0);
  assert.equal((await read.searchSkill("reader", { q: ".*" }, READER)).hits.length, 0, "the query is plain text, not a pattern");

  const many = await read.searchSkill("reader", { q: "nothing to see" }, READER);
  assert.equal(many.hits.length, SKILL_LIMITS.searchHits);
  assert.equal(many.truncated, true);

  const w = await read.searchSkill("reader", { q: "only in the proposal", seq: 2 }, WRITER);
  assert.deepEqual(w.hits.map((h) => [h.path, h.line]), [["reference/secret-plan.md", 1]]);
  await refuses(() => read.searchSkill("reader", { q: "needle", seq: 2 }, READER), "no_version");
  await refuses(() => read.searchSkill("reader", { q: "x" }, READER), "bad_query");
  await refuses(() => read.searchSkill("reader", { q: "y".repeat(201) }, READER), "bad_query");
  await refuses(() => read.searchSkill("reader", { q: 7 }, READER), "bad_query");
  // A long hit line is cut around the match.
  const wide = await read.searchSkill("reader", { q: "ééééé", glob: "reference/wide.txt" }, READER);
  assert.ok(wide.hits[0].text.length < 300);
});

test("diff names paths only; the .zip download round-trips; ranges are parsed strictly", async () => {
  const d = await read.skillDiff("reader", undefined, undefined, WRITER);
  assert.deepEqual(d, { from: 1, to: 2, added: ["reference/secret-plan.md"], changed: [], removed: ["scripts/tool.py"], truncated: false });
  const first = await read.skillDiff("reader", undefined, undefined, READER);
  assert.equal(first.from, null);
  assert.equal(first.to, 1);
  assert.equal(first.added.length, 7);
  await refuses(() => read.skillDiff("reader", 1, 2, READER), "no_version");

  const pkg = await read.skillPackage("reader", undefined, READER);
  assert.equal(pkg.filename, "reader.zip");
  const entries = listZip(pkg.bytes, { maxEntries: 100 });
  assert.ok(entries.every((e) => e.name.startsWith("reader/")), "the skill's folder is at the top");
  assert.equal(entries.length, 7);
  const skillMd = entries.find((e) => e.name === "reader/SKILL.md")!;
  assert.equal(Buffer.from(readZipEntry(pkg.bytes, skillMd, inflateRaw)).toString("utf8"), md("reader"));
  // What comes out goes back in unchanged.
  assert.equal((await ingest.importZip({ bytes: Buffer.from(pkg.bytes), name: "reader-copy", who: YOU }).catch((e: unknown) => e)) instanceof SkillError, true, "SKILL.md names 'reader', so a copy under another name is refused");
  await refuses(() => read.skillPackage("reader", 2, READER), "no_version");

  assert.equal(read.parseRange(null, 100), null);
  assert.deepEqual(read.parseRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(read.parseRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(read.parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(read.parseRange("bytes=50-999", 100), { start: 50, end: 99 });
  assert.equal(read.parseRange("bytes=100-", 100), "unsatisfiable");
  assert.equal(read.parseRange("bytes=-0", 100), "unsatisfiable");
  assert.equal(read.parseRange("bytes=0-1,5-6", 100), null);
  assert.equal(read.parseRange("lines=0-1", 100), null);
  assert.equal(read.parseRange("bytes=9-2", 100), null);
});
