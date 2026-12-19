import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The three ways a skill gets in — an upload session, a .zip, text — driven through the real code
  on the in-memory document store and the on-disk object store.

  >>> WHY: bytes are stored under the hash the CLIENT declared and are shared by every skill that
  lists that hash. These tests pin the promise that makes that safe: a file is filed under a hash
  only after the server has hashed it itself, and a session is usable only by the caller that
  opened it.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-uploads-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-uploads";
delete process.env.PHD_GCS_BUCKET;

const { getObjectStore, getDocStore, resetStores } = await import("../src/lib/store");
const { SKILL_UPLOADS } = await import("../src/lib/store/collections");
const { skillBlobKey, skillStagingPrefix, SkillError, SKILL_LIMITS, EMPTY_SHA256 } = await import("../src/lib/skills/contract");
const up = await import("../src/lib/skills/uploads");
const ingest = await import("../src/lib/skills/ingest");
const svc = await import("../src/lib/skills/service");
const { writeZip } = await import("../src/lib/skills/zip");
const { deflateRaw } = await import("../src/lib/skills/zipNode");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const YOU = { by: "you" as const, name: "Asha", userId: "u_owner", owner: true };
const AI = { by: "ai" as const, name: "ci key", userId: "u_member", owner: false };
const WRITER = { canWrite: true, canPublish: true };
const READER = { canWrite: false, canPublish: false };
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const md = (name: string, body = "Follow the steps.") => `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n---\n# ${name}\n\n${body}\n`;
const entry = (p: string, content: string | Buffer) => {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return { path: p, size: data.length, sha256: sha(data), data };
};
const listOf = (files: { path: string; size: number; sha256: string }[]) => files.map(({ path: p, size, sha256 }) => ({ path: p, size, sha256 }));

async function refuses(fn: () => Promise<unknown>, code: string, check?: (e: InstanceType<typeof SkillError>) => void) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof SkillError, `expected a SkillError, got ${String(e)}`);
    assert.equal(e.code, code);
    check?.(e);
    return true;
  });
}

/** A buffer of `n` bytes that is not all one value (so parts differ from each other). */
const filler = (n: number, seed: number) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += 4096) b.writeUInt32LE((i * 2654435761 + seed) >>> 0, Math.min(i, n - 4)); return b; };

test("an upload session: only missing files are asked for, each is checked, the version is created", async () => {
  const files = [entry("SKILL.md", md("big-one")), entry("reference/a.md", "# A\n"), entry("reference/copy-of-a.md", "# A\n"), entry("empty.txt", "")];
  const start = await up.startUpload({ name: "big-one", note: "first", files: listOf(files) }, "t:tok_ci");
  assert.equal(start.unchanged, false);
  if (start.unchanged) return;
  assert.match(start.uploadId, /^[A-Za-z0-9_-]{20,40}$/);
  assert.equal(start.partBytes, SKILL_LIMITS.partBytes);
  // Two distinct contents: the duplicate and the empty file are not asked for.
  assert.deepEqual(start.missing.map((m) => m.sha256).sort(), [files[0].sha256, files[1].sha256].sort());
  assert.ok(start.missing.every((m) => m.url === undefined), "local disk cannot sign: everything goes through the app");

  // Committing early says exactly what is missing and keeps the session open.
  await refuses(() => up.commitUpload(start.uploadId, "t:tok_ci", AI), "incomplete", (e) => assert.equal(e.extra.missing?.length, 2));

  // Someone else's token cannot touch the session — same answer as an id that does not exist.
  await refuses(() => up.putPart(start.uploadId, "t:tok_other", files[0].sha256, null, files[0].data), "no_upload");
  await refuses(() => up.commitUpload(start.uploadId, "t:tok_other", AI), "no_upload");
  await refuses(() => up.cancelUpload(start.uploadId, "u:u_owner"), "no_upload");
  await refuses(() => up.commitUpload("x".repeat(24), "t:tok_ci", AI), "no_upload");
  await refuses(() => up.commitUpload("../../etc", "t:tok_ci", AI), "no_upload");

  // Wrong bytes for a small file are refused on arrival; a file that is not in the list is refused.
  await refuses(() => up.putPart(start.uploadId, "t:tok_ci", files[0].sha256, null, Buffer.from(md("big-one", "tampered").padEnd(files[0].size, " ").slice(0, files[0].size))), "sha_mismatch", (e) => assert.equal(e.extra.path, "SKILL.md"));
  await refuses(() => up.putPart(start.uploadId, "t:tok_ci", "ab".repeat(32), null, Buffer.from("x")), "bad_request");
  await refuses(() => up.putPart(start.uploadId, "t:tok_ci", files[0].sha256, null, Buffer.from("short")), "bad_request");
  await refuses(() => up.putPart(start.uploadId, "t:tok_ci", files[0].sha256, "2", files[0].data), "bad_request");

  for (const f of files.slice(0, 2)) assert.equal((await up.putPart(start.uploadId, "t:tok_ci", f.sha256, null, f.data)).already, false);
  const done = await up.commitUpload(start.uploadId, "t:tok_ci", AI);
  assert.equal(done.published, false, "a token's upload waits for the owner");
  assert.equal(done.version.files, 4);
  assert.equal(done.version.note, "first");

  // The bytes are where the hash says, the staging area and the session are gone.
  const store = getObjectStore();
  assert.deepEqual(await store.get(skillBlobKey(files[1].sha256)), files[1].data);
  assert.equal(await store.stat(skillBlobKey(EMPTY_SHA256)), null, "the empty file is never stored");
  assert.deepEqual(await store.list(skillStagingPrefix(start.uploadId), 10), []);
  assert.equal(await (await getDocStore()).get(SKILL_UPLOADS, start.uploadId), null);
  await refuses(() => up.commitUpload(start.uploadId, "t:tok_ci", AI), "no_upload");

  // The same list again: nothing to do. One changed file: only that file is asked for.
  const same = await up.startUpload({ name: "big-one", files: listOf(files) }, "t:tok_ci");
  assert.equal(same.unchanged, true);
  const changed = [entry("SKILL.md", md("big-one", "Second version.")), ...files.slice(1)];
  const next = await up.startUpload({ name: "big-one", files: listOf(changed) }, "t:tok_ci");
  assert.equal(next.unchanged, false);
  if (next.unchanged) return;
  assert.deepEqual(next.missing.map((m) => m.sha256), [changed[0].sha256]);
  await up.cancelUpload(next.uploadId, "t:tok_ci");
  assert.equal(await (await getDocStore()).get(SKILL_UPLOADS, next.uploadId), null);
});

test("a large file goes in parts; the server joins and hashes it, and refuses a file whose parts do not add up", async () => {
  const big = filler(SKILL_LIMITS.partBytes * 2 + 12_345, 7);
  const files = [entry("SKILL.md", md("parts")), entry("assets/model.bin", big)];
  const start = await up.startUpload({ name: "parts", files: listOf(files) }, "u:u_owner");
  assert.equal(start.unchanged, false);
  if (start.unchanged) return;
  const P = SKILL_LIMITS.partBytes;
  const part = (n: number) => big.subarray((n - 1) * P, Math.min(n * P, big.length));

  await up.putPart(start.uploadId, "u:u_owner", files[0].sha256, null, files[0].data);
  await refuses(() => up.putPart(start.uploadId, "u:u_owner", files[1].sha256, "4", part(1)), "bad_request");
  await refuses(() => up.putPart(start.uploadId, "u:u_owner", files[1].sha256, "1", part(3)), "bad_request");   // a middle part is exactly 8 MB
  // Part 2 carries the wrong bytes (right length): only the commit can see that, and it must.
  await up.putPart(start.uploadId, "u:u_owner", files[1].sha256, "1", part(1));
  await up.putPart(start.uploadId, "u:u_owner", files[1].sha256, "2", Buffer.alloc(P, 9));
  await refuses(() => up.commitUpload(start.uploadId, "u:u_owner", YOU), "incomplete");                          // part 3 not sent yet
  await up.putPart(start.uploadId, "u:u_owner", files[1].sha256, "3", part(3));
  await refuses(() => up.commitUpload(start.uploadId, "u:u_owner", YOU), "sha_mismatch", (e) => assert.equal(e.extra.path, "assets/model.bin"));
  assert.equal(await getObjectStore().stat(skillBlobKey(files[1].sha256)), null, "nothing was filed under the declared hash");
  assert.equal((await getObjectStore().list(skillStagingPrefix(start.uploadId), 20)).filter((o) => !o.key.endsWith("files.json")).length, 0, "nothing of the bad file is kept");

  // Sent again, correctly this time.
  for (const n of [1, 2, 3]) await up.putPart(start.uploadId, "u:u_owner", files[1].sha256, String(n), part(n));
  const done = await up.commitUpload(start.uploadId, "u:u_owner", YOU);
  assert.equal(done.published, true);
  assert.equal(done.version.bytes, files[0].size + big.length);
  const st = await getObjectStore().stat(skillBlobKey(files[1].sha256));
  assert.equal(st?.size, big.length);
  const head = await getObjectStore().getRange(skillBlobKey(files[1].sha256), P - 4, P + 3);
  assert.deepEqual(head, big.subarray(P - 4, P + 4), "the joined file is byte-identical across a part boundary");
});

test("a file list that would be refused uploads nothing; sessions expire; a caller holds at most ten", async () => {
  await refuses(() => up.startUpload({ name: "Bad Name", files: [] }, "t:a"), "bad_name");
  await refuses(() => up.startUpload({ name: "ok", files: [{ path: "../x", size: 1, sha256: "ab".repeat(32) }] }, "t:a"), "bad_path");
  await refuses(() => up.startUpload({ name: "ok", files: [{ path: "a.md", size: 1, sha256: "ab".repeat(32) }] }, "t:a"), "bad_manifest");
  await refuses(() => up.startUpload({ name: "ok", note: 5, files: [] }, "t:a"), "bad_request");
  await refuses(() => up.startUpload(null, "t:a"), "bad_request");
  const twoSizes = [{ path: "SKILL.md", size: 10, sha256: "cd".repeat(32) }, { path: "b.md", size: 11, sha256: "cd".repeat(32) }];
  await refuses(() => up.startUpload({ name: "ok", files: twoSizes }, "t:a"), "bad_manifest");

  const ids: string[] = [];
  for (let i = 0; i < SKILL_LIMITS.uploadsPerCaller; i++) {
    const s = await up.startUpload({ name: `many-${i}`, files: listOf([entry("SKILL.md", md(`many-${i}`))]) }, "t:busy");
    if (!s.unchanged) ids.push(s.uploadId);
  }
  assert.equal(ids.length, SKILL_LIMITS.uploadsPerCaller);
  await refuses(() => up.startUpload({ name: "one-more", files: listOf([entry("SKILL.md", md("one-more"))]) }, "t:busy"), "rate_limited");
  // Another caller is not affected.
  const other = await up.startUpload({ name: "one-more", files: listOf([entry("SKILL.md", md("one-more"))]) }, "t:calm");
  assert.equal(other.unchanged, false);

  // An hour later: the session answers 410, and housekeeping removes it with what it staged.
  const docs = await getDocStore();
  const f = entry("SKILL.md", md("many-0"));
  await up.putPart(ids[0], "t:busy", f.sha256, null, f.data);
  await docs.patch(SKILL_UPLOADS, ids[0], { expiresAt: new Date(Date.now() - 1000).toISOString() });
  await refuses(() => up.putPart(ids[0], "t:busy", f.sha256, null, f.data), "expired");
  await refuses(() => up.commitUpload(ids[0], "t:busy", AI), "expired");
  assert.equal(await up.sweepUploads(), 1);
  assert.equal(await docs.get(SKILL_UPLOADS, ids[0]), null);
  assert.deepEqual(await getObjectStore().list(skillStagingPrefix(ids[0]), 10), []);
  // …which frees a place for the busy caller.
  const again = await up.startUpload({ name: "one-more-2", files: listOf([entry("SKILL.md", md("one-more-2"))]) }, "t:busy");
  assert.equal(again.unchanged, false);
});

test("a SKILL.md that breaks the rules ends the session with every reason", async () => {
  const files = [entry("SKILL.md", "---\nname: wrong-name\ndescription: x\n---\nbody\n")];
  const s = await up.startUpload({ name: "strict", files: listOf(files) }, "u:u_owner");
  if (s.unchanged) return assert.fail("unexpected");
  await up.putPart(s.uploadId, "u:u_owner", files[0].sha256, null, files[0].data);
  await refuses(() => up.commitUpload(s.uploadId, "u:u_owner", YOU), "skill_content", (e) => assert.ok((e.extra.reasons ?? []).length >= 1));
  assert.equal(await (await getDocStore()).get(SKILL_UPLOADS, s.uploadId), null);
  await refuses(() => svc.skillDetail("strict", undefined, WRITER), "not_found");
});

const zipOf = (files: Record<string, string | Buffer>) =>
  Buffer.from(writeZip(Object.entries(files).map(([name, c]) => ({ name, data: Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8") })), deflateRaw));

test("a .zip: the wrapper folder is dropped, system files are left out, the name comes from SKILL.md", async () => {
  const zip = zipOf({
    "zipped-skill/SKILL.md": md("zipped-skill"),
    "zipped-skill/reference/guide.md": "# Guide\n".repeat(200),
    "zipped-skill/.DS_Store": "junk",
    "__MACOSX/zipped-skill/._SKILL.md": "junk",
  });
  const r = await ingest.importZip({ bytes: zip, who: YOU, note: "from a zip" });
  assert.equal(r.skill.name, "zipped-skill");
  assert.equal(r.published, true);
  assert.equal(r.version.files, 2);
  assert.deepEqual(r.skipped?.sort(), ["__MACOSX/zipped-skill/._SKILL.md", "zipped-skill/.DS_Store"]);
  const d = await svc.skillDetail("zipped-skill", undefined, READER);
  assert.deepEqual(d.files.map((f) => f.path), ["SKILL.md", "reference/guide.md"]);
  assert.match(d.skillMd, /Follow the steps\./);

  // The same .zip again changes nothing; a token's .zip waits.
  assert.equal((await ingest.importZip({ bytes: zip, who: YOU })).unchanged, true);
  const t = await ingest.importZip({ bytes: zipOf({ "SKILL.md": md("zipped-skill", "From a token.") }), name: "zipped-skill", who: AI });
  assert.equal(t.published, false);
  assert.match((await svc.skillDetail("zipped-skill", undefined, READER)).skillMd, /Follow the steps\./);
});

test("a .zip that would be refused leaves nothing in the bucket", async () => {
  const store = getObjectStore();
  const unique = `only in this refused zip ${Math.random()}`;
  // SKILL.md names another skill than ?name=
  await refuses(() => ingest.importZip({ bytes: zipOf({ "SKILL.md": md("someone-else"), "notes.md": unique }), name: "refused", who: YOU }), "skill_content");
  assert.equal(await store.stat(skillBlobKey(sha(unique))), null);
  await refuses(() => ingest.importZip({ bytes: zipOf({ "README.md": "no skill here" }), name: "refused", who: YOU }), "bad_manifest");
  await refuses(() => ingest.importZip({ bytes: zipOf({ "SKILL.md": "no front matter" }), who: YOU }), "bad_name");
  await refuses(() => ingest.importZip({ bytes: Buffer.from("this is not a zip at all, just text"), name: "refused", who: YOU }), "bad_zip");
  await refuses(() => ingest.importZip({ bytes: Buffer.alloc(0), name: "refused", who: YOU }), "bad_zip");
  await refuses(() => svc.skillDetail("refused", undefined, WRITER), "not_found");
});

test("text from Claude: a merge changes one file of a skill and waits; replace and remove behave as named", async () => {
  await ingest.importZip({ bytes: zipOf({ "SKILL.md": md("texty"), "reference/a.md": "A1\n", "reference/b.md": "B1\n", "assets/logo.png": Buffer.from([137, 80, 78, 71]) }), who: YOU });

  const r = await ingest.putText("texty", { files: [{ path: "reference/a.md", content: "A2\n" }], remove: ["reference/b.md"], note: "fix a" }, AI);
  assert.equal(r.published, false, "a token's text change waits");
  assert.deepEqual(r.version.changes, { added: 0, changed: 1, removed: 1 });
  const proposal = await svc.skillDetail("texty", r.version.seq, WRITER);
  assert.deepEqual(proposal.files.map((f) => f.path), ["SKILL.md", "assets/logo.png", "reference/a.md"]);
  assert.equal((await svc.skillDetail("texty", undefined, READER)).files.length, 4, "readers still have the published four files");

  // A person's merge builds on the newest version (the proposal) and goes live.
  const p = await ingest.putText("texty", { files: [{ path: "reference/c.md", content: "C1\n" }] }, YOU);
  assert.equal(p.published, true);
  assert.deepEqual((await svc.skillDetail("texty", undefined, READER)).files.map((f) => f.path), ["SKILL.md", "assets/logo.png", "reference/a.md", "reference/c.md"]);

  // replace: the files ARE the skill.
  const rep = await ingest.putText("texty", { mode: "replace", files: [{ path: "SKILL.md", content: md("texty", "Only this.") }] }, YOU);
  assert.equal(rep.version.files, 1);

  // A new skill made of text.
  const fresh = await ingest.putText("from-text", { files: [{ path: "SKILL.md", content: md("from-text") }] }, AI);
  assert.equal(fresh.version.seq, 1);
  assert.equal(fresh.published, false);

  await refuses(() => ingest.putText("texty", { files: [{ path: "assets/x.png", content: "not really a png" }] }, AI), "not_text");
  await refuses(() => ingest.putText("texty", { files: [{ path: "../escape.md", content: "x" }] }, AI), "bad_path");
  await refuses(() => ingest.putText("texty", { files: [{ path: "big.md", content: "x".repeat(SKILL_LIMITS.textFileBytes + 1) }] }, AI), "too_large");
  await refuses(() => ingest.putText("texty", {}, AI), "bad_request");
  await refuses(() => ingest.putText("texty", { mode: "replace", remove: ["SKILL.md"] }, AI), "bad_request");
  await refuses(() => ingest.putText("texty", { remove: ["SKILL.md"] }, AI), "bad_manifest");   // a skill cannot lose its SKILL.md
  await refuses(() => ingest.putText("texty", { files: [{ path: "SKILL.md", content: 7 }] }, AI), "bad_request");
});
