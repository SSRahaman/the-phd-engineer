import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The skills library's part of the daily tidy-up, run through the real `runHousekeeping` on the
  in-memory document store and the on-disk object store.

  >>> WHY these tests exist: this is the one place in the library that removes things without a
  person asking. Each test below is a promise about what it may NOT remove: a skill that can still
  be restored, a skill somebody restored a moment ago, an upload that is still open, and the row
  that keeps a deleted skill's name taken until every other row about it is gone.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-gc-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skills-gc";
process.env.PHD_CRON_SECRET = ["cron", "for", "the", "gc", "test"].join("-");
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_SKILLS_QUOTA_MB;

const { getObjectStore, getDocStore, resetStores } = await import("../src/lib/store");
const { AUDIT, SKILLS, SKILL_INSTALLS, SKILL_UPLOADS, skillVersions } = await import("../src/lib/store/collections");
const { checkManifestFiles, skillBlobKey, skillManifestKey, skillStagingPrefix, SkillError, SKILL_LIMITS } = await import("../src/lib/skills/contract");
const blobs = await import("../src/lib/skills/blobs");
const svc = await import("../src/lib/skills/service");
const up = await import("../src/lib/skills/uploads");
const { syncInstalls } = await import("../src/lib/skills/sync");
const gc = await import("../src/lib/skills/gc");
const { runHousekeeping } = await import("../src/lib/files");
const cron = await import("../src/app/api/cron/housekeeping/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const YOU = { by: "you" as const, name: "Asha", userId: "u_owner" };
const DAY = 86_400_000;
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const md = (name: string, body = "Follow the steps.") => `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n---\n# ${name}\n\n${body}\n`;

/** Put a skill's files in the bucket by hash and create a version, as a signed-in person. */
async function push(name: string, body?: string) {
  const store = getObjectStore();
  const files: Record<string, string> = { "SKILL.md": md(name, body), "reference/guide.md": `# Guide to ${name}\n` };
  const list = [];
  for (const [p, content] of Object.entries(files)) {
    const bytes = Buffer.from(content, "utf8");
    await store.put(skillBlobKey(sha(bytes)), bytes, "application/octet-stream");
    list.push({ path: p, size: bytes.length, sha256: sha(bytes) });
  }
  const checked = checkManifestFiles(list);
  assert.ok(checked.ok, checked.ok ? "" : checked.message);
  return svc.finalizeVersion({ name, files: checked.files, who: YOU });
}

/** Delete a skill and move the moment it was deleted `ms` into the past. */
async function deletedAgo(name: string, ms: number) {
  await svc.deleteSkill(name, YOU);
  await (await getDocStore()).patch(SKILLS, name, { deletedAt: new Date(Date.now() - ms).toISOString() });
}

const versionCount = async (name: string) => (await (await getDocStore()).query(skillVersions(name), { limit: 200 })).length;
const installsOf = async (name: string) => (await (await getDocStore()).query(SKILL_INSTALLS, { where: [["name", "==", name]], limit: 200 })).length;
const rowOf = async (name: string) => (await getDocStore()).get<{ deletedAt?: string | null }>(SKILLS, name);

async function refuses(fn: () => Promise<unknown>, code: string) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof SkillError, `expected a SkillError, got ${String(e)}`);
    assert.equal(e.code, code);
    return true;
  });
}

test("an upload session past its hour is closed with what it staged; one still open is left alone", async () => {
  const docs = await getDocStore();
  const store = getObjectStore();
  const start = async (name: string) => {
    const data = Buffer.from(md(name), "utf8");
    const s = await up.startUpload({ name, files: [{ path: "SKILL.md", size: data.length, sha256: sha(data) }] }, "t:tok_ci");
    assert.equal(s.unchanged, false);
    if (s.unchanged) throw new Error("unreachable");
    await up.putPart(s.uploadId, "t:tok_ci", sha(data), null, data);
    return s.uploadId;
  };
  const stale = await start("stale-upload");
  const open = await start("open-upload");
  assert.ok((await store.list(skillStagingPrefix(stale), 50)).length > 0, "the stale session has staged files");
  await docs.patch(SKILL_UPLOADS, stale, { expiresAt: new Date(Date.now() - 60_000).toISOString() });

  const report = await runHousekeeping();
  assert.deepEqual(report.skills, { uploads: 1, purged: 0 });
  assert.equal(await docs.get(SKILL_UPLOADS, stale), null);
  assert.deepEqual(await store.list(skillStagingPrefix(stale), 50), []);
  // The open one is untouched: its row and its staged file are still there, and it can still be finished.
  assert.ok(await docs.get(SKILL_UPLOADS, open));
  assert.ok((await store.list(skillStagingPrefix(open), 50)).length > 0);
  const done = await up.commitUpload(open, "t:tok_ci", YOU);
  assert.equal(done.version.seq, 1);
  // The report is saved for the Settings page.
  const saved = await docs.get<{ skills?: unknown }>("settings", "housekeeping");
  assert.deepEqual(saved?.skills, { uploads: 1, purged: 0 });
});

test("an upload session that cannot be closed is not counted, is reported, and is closed by the next run", async () => {
  const docs = await getDocStore();
  const data = Buffer.from(md("held-upload"), "utf8");
  const s = await up.startUpload({ name: "held-upload", files: [{ path: "SKILL.md", size: data.length, sha256: sha(data) }] }, "t:tok_ci");
  if (s.unchanged) throw new Error("unreachable");
  await docs.patch(SKILL_UPLOADS, s.uploadId, { expiresAt: new Date(Date.now() - 60_000).toISOString() });
  const realDelete = docs.delete.bind(docs);
  docs.delete = (async (coll: string, id: string) => {
    if (coll === SKILL_UPLOADS) throw new Error("the store is briefly down");
    return realDelete(coll, id);
  }) as typeof docs.delete;
  let report;
  try { report = await runHousekeeping(); } finally { docs.delete = realDelete; }
  assert.equal(report.skills?.uploads, 0);
  assert.equal(report.skills?.error, "an upload session could not be closed: the store is briefly down");
  assert.ok(!report.skills?.error?.includes(s.uploadId), "a session's id is never put in a report");
  assert.ok(await docs.get(SKILL_UPLOADS, s.uploadId));
  assert.deepEqual((await runHousekeeping()).skills, { uploads: 1, purged: 0 });
  assert.equal(await docs.get(SKILL_UPLOADS, s.uploadId), null);
});

test("a skill deleted longer ago than it can be restored loses its rows and frees its name; the others stay", async () => {
  const docs = await getDocStore();
  const first = await push("old-one");
  await push("old-one", "Second version.");
  const recent = await push("recent-one");
  const live = await push("live-one");
  // Two devices report what they hold.
  await syncInstalls("dev_a", [
    { name: "old-one", digest: first.version.digest, seq: 1, scope: "user", lite: false },
    { name: "live-one", digest: live.version.digest, seq: 1, scope: "user", lite: false },
  ]);
  await syncInstalls("dev_b", [{ name: "old-one", digest: first.version.digest, seq: 1, scope: "project", lite: true }]);
  assert.equal(await versionCount("old-one"), 2);
  assert.equal(await installsOf("old-one"), 2);

  await deletedAgo("old-one", (SKILL_LIMITS.deletedDays + 1) * DAY);
  await deletedAgo("recent-one", (SKILL_LIMITS.deletedDays - 1) * DAY);
  // While it is only soft-deleted, the name is taken.
  await refuses(() => push("old-one", "A different skill."), "conflict");

  const report = await runHousekeeping();
  assert.deepEqual(report.skills, { uploads: 0, purged: 1 });
  assert.equal(await rowOf("old-one"), null);
  assert.equal(await versionCount("old-one"), 0);
  assert.equal(await installsOf("old-one"), 0);

  // Deleted 29 days ago: every row is still there and a person can bring it back.
  assert.equal(await versionCount("recent-one"), 1);
  const back = await svc.restoreSkill("recent-one", YOU);
  assert.equal(back.published?.digest, recent.version.digest);
  // A live skill and what devices said about it are not touched.
  assert.equal((await rowOf("live-one"))?.deletedAt ?? null, null);
  assert.equal(await versionCount("live-one"), 1);
  assert.equal(await installsOf("live-one"), 1);

  // The name is free, and a new skill under it starts its own history at version 1.
  const again = await push("old-one", "A different skill.");
  assert.equal(again.version.seq, 1);
  assert.equal(again.published, true);
  assert.equal(await versionCount("old-one"), 1);

  // The removal is on the record.
  await new Promise((r) => setTimeout(r, 20));
  const logged = await docs.query<{ event: string; actor: string; detail: string }>(AUDIT, { where: [["event", "==", "skill.purge"]], limit: 20 });
  assert.deepEqual(logged.map((l) => [l.actor, l.detail]), [["housekeeping", "old-one"]]);
});

test("inside the hour after the window closes, nothing is removed yet", async () => {
  await push("edge-one");
  // 30 days and 30 minutes: a restore is already refused, the purge still waits (PURGE_MARGIN_MS).
  await deletedAgo("edge-one", SKILL_LIMITS.deletedDays * DAY + gc.PURGE_MARGIN_MS / 2);
  await refuses(() => svc.restoreSkill("edge-one", YOU), "not_found");
  assert.deepEqual((await gc.purgeDeletedSkills()).purged, []);
  assert.ok(await rowOf("edge-one"));
  assert.equal(await versionCount("edge-one"), 1);
  // Past the margin it goes.
  assert.deepEqual((await gc.purgeDeletedSkills(Date.now() + gc.PURGE_MARGIN_MS)).purged, ["edge-one"]);
});

test("a deleted date that cannot be read is never taken for an old one", async () => {
  await push("odd-date");
  await svc.deleteSkill("odd-date", YOU);
  await (await getDocStore()).patch(SKILLS, "odd-date", { deletedAt: "some day last spring" });
  assert.deepEqual((await gc.purgeDeletedSkills(Date.now() + 400 * DAY)).purged, []);
  assert.ok(await rowOf("odd-date"));
  assert.equal(await versionCount("odd-date"), 1);
});

test("a skill restored between the listing and its turn is left alone", async () => {
  const docs = await getDocStore();
  await push("racer");
  await deletedAgo("racer", (SKILL_LIMITS.deletedDays + 2) * DAY);
  // The listing answers with the row as it was; by the time the purge acts on it, a person has it back.
  const realQuery = docs.query.bind(docs);
  docs.query = (async (coll: string, q?: unknown) => {
    const rows = await realQuery(coll, q as never);
    if (coll === SKILLS) await docs.patch(SKILLS, "racer", { deletedAt: null, deletedBy: null });
    return rows;
  }) as typeof docs.query;
  try {
    assert.deepEqual((await gc.purgeDeletedSkills()).purged, []);
  } finally {
    docs.query = realQuery;
  }
  assert.equal((await rowOf("racer"))?.deletedAt ?? null, null);
  assert.equal(await versionCount("racer"), 1);
});

test("a skill that cannot be removed keeps its name taken, is reported, and does not stop the others", async () => {
  const docs = await getDocStore();
  await push("stuck-one");
  await push("fine-one");
  await deletedAgo("stuck-one", (SKILL_LIMITS.deletedDays + 3) * DAY);
  await deletedAgo("fine-one", (SKILL_LIMITS.deletedDays + 3) * DAY);
  const realDeleteWhere = docs.deleteWhere.bind(docs);
  docs.deleteWhere = (async (coll: string, q?: unknown) => {
    if (coll === SKILL_INSTALLS && JSON.stringify(q).includes("stuck-one")) throw new Error("the store is briefly down");
    return realDeleteWhere(coll, q as never);
  }) as typeof docs.deleteWhere;
  let report;
  try {
    report = await runHousekeeping();
  } finally {
    docs.deleteWhere = realDeleteWhere;
  }
  assert.equal(report.skills?.purged, 1);
  assert.match(report.skills?.error ?? "", /^stuck-one: the store is briefly down/);
  assert.equal(await rowOf("fine-one"), null);
  // The row that keeps the name taken is still there: nothing can be created under it meanwhile.
  assert.ok((await rowOf("stuck-one"))?.deletedAt);
  await refuses(() => push("stuck-one", "A different skill."), "conflict");
  // The next run finishes the job.
  assert.deepEqual((await runHousekeeping()).skills, { uploads: 0, purged: 1 });
  assert.equal(await rowOf("stuck-one"), null);
});

test("the scheduler's route answers 500 when the skills half did not finish, 200 when it did", async () => {
  const docs = await getDocStore();
  const call = () => cron.POST(new Request("http://localhost/api/cron/housekeeping", { method: "POST", headers: { authorization: `Bearer ${process.env.PHD_CRON_SECRET}` } }));
  await push("cron-one");
  await deletedAgo("cron-one", (SKILL_LIMITS.deletedDays + 3) * DAY);
  const realDelete = docs.delete.bind(docs);
  docs.delete = (async (coll: string, id: string) => {
    if (coll === SKILLS) throw new Error("no");
    return realDelete(coll, id);
  }) as typeof docs.delete;
  let bad;
  try { bad = await call(); } finally { docs.delete = realDelete; }
  assert.equal(bad.status, 500);
  const badBody = await bad.json();
  assert.equal(badBody.ok, false);
  assert.match(badBody.skills.error, /^cron-one: /);

  const good = await call();
  assert.equal(good.status, 200);
  const goodBody = await good.json();
  assert.equal(goodBody.ok, true);
  assert.deepEqual(goodBody.skills, { uploads: 0, purged: 1 });
  // Without the secret the route stays closed.
  assert.equal((await cron.POST(new Request("http://localhost/api/cron/housekeeping", { method: "POST" }))).status, 401);
});

test("a library larger than one page is walked to its end", async () => {
  const docs = await getDocStore();
  // Rows written directly: 230 live skills sort before the one deleted skill, which is on the second page.
  for (let i = 0; i < 230; i++) await docs.set(SKILLS, `bulk-${String(i).padStart(3, "0")}`, { name: `bulk-${i}`, deletedAt: null });
  await docs.set(SKILLS, "zz-last", { name: "zz-last", deletedAt: new Date(Date.now() - 90 * DAY).toISOString() });
  await docs.set(skillVersions("zz-last"), "000001", { seq: 1, digest: "ab".repeat(32) });
  const r = await gc.purgeDeletedSkills();
  assert.deepEqual(r, { purged: ["zz-last"], errors: [] });
  assert.equal(await versionCount("zz-last"), 0);
  assert.equal((await docs.query(SKILLS, { where: [["deletedAt", "==", null]], limit: 500 })).length >= 230, true);
  await docs.deleteWhere(SKILLS, {});
});

/* ── what a writer does so that removing unused files is safe (lib/skills/blobs.ts) ── */

/** Where the on-disk object store keeps `key`, to set a file's age from outside. */
const onDisk = (key: string) => path.join(dir, "objects", key);
const setAge = (key: string, ms: number) => { const t = new Date(Date.now() - ms); utimesSync(onDisk(key), t, t); };
const ageOf = (key: string) => Date.now() - statSync(onDisk(key)).mtimeMs;
const HOUR = 3_600_000;

/** Put files in the bucket by hash WITHOUT creating a version: the state just before a commit. */
async function stage(files: Record<string, string>) {
  const store = getObjectStore();
  const list = [];
  for (const [p, content] of Object.entries(files)) {
    const bytes = Buffer.from(content, "utf8");
    await store.put(skillBlobKey(sha(bytes)), bytes, "application/octet-stream");
    list.push({ path: p, size: bytes.length, sha256: sha(bytes) });
  }
  const checked = checkManifestFiles(list);
  assert.ok(checked.ok, checked.ok ? "" : checked.message);
  return checked.files;
}

test("a stored file that a new version reuses is made young first; a young one is left as it is", async () => {
  const files = await stage({ "SKILL.md": md("reuser"), "big/old.bin": "bytes stored long ago", "big/recent.bin": "bytes stored an hour ago" });
  const oldKey = skillBlobKey(sha("bytes stored long ago"));
  const recentKey = skillBlobKey(sha("bytes stored an hour ago"));
  setAge(oldKey, 48 * HOUR);
  setAge(recentKey, HOUR);
  const r = await svc.finalizeVersion({ name: "reuser", files, who: YOU });
  assert.equal(r.version.seq, 1);
  // Two days old when it was reused: by the time a version names it, it reads as just changed.
  assert.ok(ageOf(oldKey) < 60_000, `the old file is ${Math.round(ageOf(oldKey) / 1000)} s old now`);
  // An hour old: young enough to lean on, so it was not written to.
  assert.ok(Math.abs(ageOf(recentKey) - HOUR) < 60_000, "the recent file kept its time");
  assert.equal((await getObjectStore().get(oldKey))?.toString("utf8"), "bytes stored long ago");
});

test("an upload is told a file is already there only after that file was made young", async () => {
  const data = Buffer.from("shared by two skills, stored long ago", "utf8");
  const key = skillBlobKey(sha(data));
  await getObjectStore().put(key, data, "application/octet-stream");
  setAge(key, 72 * HOUR);
  const mdBytes = Buffer.from(md("second-user"), "utf8");
  const s = await up.startUpload({ name: "second-user", files: [
    { path: "SKILL.md", size: mdBytes.length, sha256: sha(mdBytes) },
    { path: "shared.bin", size: data.length, sha256: sha(data) },
  ] }, "t:tok_ci");
  if (s.unchanged) throw new Error("unreachable");
  assert.deepEqual(s.missing.map((m) => m.sha256), [sha(mdBytes)], "only SKILL.md is asked for");
  assert.ok(ageOf(key) < 60_000, "the file the client was told not to send is young now");
  await up.cancelUpload(s.uploadId, "t:tok_ci");
});

test("claimObject: yes only for an object that is there, the right size, and young or just touched", async () => {
  const store = getObjectStore();
  const key = "skills/blobs/zz/claimed";
  let touches = 0;
  const counting = { stat: store.stat, touch: async (k: string) => { touches++; return store.touch(k); } };
  assert.equal(await blobs.claimObject(counting, key, 5), false, "nothing there");
  await store.put(key, "12345", "application/octet-stream");
  assert.equal(await blobs.claimObject(counting, key, 6), false, "another size is another file");
  assert.equal(await blobs.claimObject(counting, key, 5), true);
  assert.equal(touches, 0, "a young object is not written to");
  setAge(key, blobs.REUSE_FRESH_MS + HOUR);
  assert.equal(await blobs.claimObject(counting, key, 5), true);
  assert.equal(touches, 1);
  assert.ok(ageOf(key) < 60_000);
  // A date that cannot be read is never taken for young.
  const oddDate = { stat: async () => ({ size: 5, updatedAt: "some time ago" }), touch: counting.touch };
  assert.equal(await blobs.claimObject(oddDate, key, 5), true);
  assert.equal(touches, 2);
  // The sweep takes it in the instant between the look and the touch: the answer is no.
  setAge(key, 48 * HOUR);
  const taken = { stat: store.stat, touch: async (k: string) => { await store.delete(k); return store.touch(k); } };
  assert.equal(await blobs.claimObject(taken, key, 5), false);
  assert.equal(await store.stat(key), null);
});

test("a version's file list that is stored but old is written again; a young one is left", async () => {
  const files = await stage({ "SKILL.md": md("listed") });
  const digest = await blobs.putManifest("listed", files);
  const key = skillManifestKey(digest);
  setAge(key, 48 * HOUR);
  assert.equal(await blobs.putManifest("listed", files), digest);
  assert.ok(ageOf(key) < 60_000, "an old list is fresh again before a version names it");
  setAge(key, HOUR);
  await blobs.putManifest("listed", files);
  assert.ok(Math.abs(ageOf(key) - HOUR) < 60_000, "a young list is not rewritten");
  assert.equal((await blobs.loadManifest(digest)).files.length, 1);
});
