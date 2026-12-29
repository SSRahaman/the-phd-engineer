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
const { ATTACHMENTS, AUDIT, SETTINGS, SKILLS, SKILL_INSTALLS, SKILL_UPLOADS, skillVersions } = await import("../src/lib/store/collections");
const { checkManifestFiles, EMPTY_SHA256, seqId, skillBlobKey, skillManifestKey, skillStagingPrefix, SkillError, SKILL_LIMITS } = await import("../src/lib/skills/contract");
const { eachLimit } = await import("../src/lib/skills/pool");
const blobs = await import("../src/lib/skills/blobs");
const svc = await import("../src/lib/skills/service");
const up = await import("../src/lib/skills/uploads");
const { syncInstalls } = await import("../src/lib/skills/sync");
const gc = await import("../src/lib/skills/gc");
const { housekeepingFault, lastHousekeeping, runHousekeeping } = await import("../src/lib/files");
const cron = await import("../src/app/api/cron/housekeeping/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const YOU = { by: "you" as const, name: "Asha", userId: "u_owner", owner: true };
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
/** The two row counts of a run. What the run did in the bucket has tests of its own further down. */
const counts = (r: unknown) => { const s = r as { uploads: number; purged: number } | null | undefined; return s ? { uploads: s.uploads, purged: s.purged } : s; };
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
  assert.deepEqual(counts(report.skills), { uploads: 1, purged: 0 });
  assert.equal(await docs.get(SKILL_UPLOADS, stale), null);
  assert.deepEqual(await store.list(skillStagingPrefix(stale), 50), []);
  // The open one is untouched: its row and its staged file are still there, and it can still be finished.
  assert.ok(await docs.get(SKILL_UPLOADS, open));
  assert.ok((await store.list(skillStagingPrefix(open), 50)).length > 0);
  const done = await up.commitUpload(open, "t:tok_ci", YOU);
  assert.equal(done.version.seq, 1);
  // The report is saved for the Settings page.
  const saved = await docs.get<{ skills?: unknown }>("settings", "housekeeping");
  assert.deepEqual(counts(saved?.skills), { uploads: 1, purged: 0 });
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
  assert.deepEqual(counts((await runHousekeeping()).skills), { uploads: 1, purged: 0 });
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
  assert.deepEqual(counts(report.skills), { uploads: 0, purged: 1 });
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
  assert.deepEqual(counts((await runHousekeeping()).skills), { uploads: 0, purged: 1 });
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
  assert.deepEqual(counts(goodBody.skills), { uploads: 0, purged: 1 });
  // Without the secret the route stays closed.
  assert.equal((await cron.POST(new Request("http://localhost/api/cron/housekeeping", { method: "POST" }))).status, 401);
});

test("a part that fails is said with the time it last worked, and the others go on (#card1921)", async (t) => {
  const docs = await getDocStore(), { RowStore } = await import("../src/lib/store/rowStore");
  t.mock.method(console, "error", () => {});
  let away: string[] = [];       // what does not answer tonight
  const query = docs.query.bind(docs), list = RowStore.prototype.listTrash;
  docs.query = (async (coll: string, q: Parameters<typeof query>[1]) => { if (coll === ATTACHMENTS && away.includes("attachments")) throw new Error("no index"); return query(coll, q); }) as typeof docs.query;
  t.mock.method(RowStore.prototype, "listTrash", function (this: InstanceType<typeof RowStore>, ...a: Parameters<typeof list>) { return away.includes("bin") ? Promise.reject(new Error(away.includes("silent") ? "" : "the database did not answer")) : list.apply(this, a); });
  t.after(() => { docs.query = query as typeof docs.query; });
  const night = async (...failing: string[]) => {
    away = failing;
    await new Promise((r) => setTimeout(r, 3));      // no two nights in one millisecond
    const res = await cron.POST(new Request("http://localhost/api/cron/housekeeping", { method: "POST", headers: { authorization: `Bearer ${process.env.PHD_CRON_SECRET}` } }));
    const { ok, ...report } = await res.json();
    assert.deepEqual(await lastHousekeeping(), { id: "housekeeping", ...report }, "the settings keep what the scheduler was told");
    return { status: res.status, ok, fault: housekeepingFault(report), ...report };
  };
  const none = { purged: 0, objects: 0 }, away1 = "the database did not answer";

  // The Bin cannot be read. Before, the whole run broke off here and left no report.
  await docs.delete(SETTINGS, "housekeeping");
  await push("after-the-bin");
  await deletedAgo("after-the-bin", (SKILL_LIMITS.deletedDays + 3) * DAY);
  const first = await night("bin");
  assert.deepEqual([first.status, first.ok, first.bin], [500, false, { ...none, error: away1, since: first.at }], "nothing ever worked: the counting starts with the first run");
  assert.deepEqual(counts(first.skills), { uploads: 0, purged: 1 }, "the part after it had its turn");
  assert.equal((await night("bin")).bin.since, first.at);
  const good = await night();
  assert.deepEqual([good.status, good.ok, good.bin, good.fault], [200, true, none, null]);

  // Two parts that fail for one night each: neither has failed for two nights.
  const one = await night("attachments");
  assert.deepEqual([one.status, one.attachments, one.bin], [500, { deleted: 0, bytes: 0, error: "no index", since: good.at }, none]);
  const two = await night("bin");
  assert.deepEqual([two.attachments, two.fault], [{ deleted: 0, bytes: 0 }, { error: away1, since: one.at }]);
  // Both fail: the one that has not worked for longest is named.
  const three = await night("bin", "attachments");
  assert.deepEqual([three.attachments.since, three.fault], [two.at, { error: away1, since: one.at }]);

  // An error without a text is a fault too, and a report from before a part knew its time counts from its own.
  await docs.set(SETTINGS, "housekeeping", { attachments: { deleted: 0, bytes: 0 }, bin: none, skills: { uploads: 0, purged: 0, error: "no" }, at: "2026-12-20T03:17:00.000Z" });
  const silent = await night("bin", "silent");
  assert.deepEqual([silent.status, silent.fault], [500, { error: "Error", since: "2026-12-20T03:17:00.000Z" }]);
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

/* ── removing from the bucket what no version names any more (sweepSkillBytes) ───────────────── */

const OCTET = "application/octet-stream";
const keysNow = async () => (await getObjectStore().list("skills/", 100_000)).map((l) => l.key).sort();
const gone = (before: string[], after: string[]) => before.filter((k) => !after.includes(k));
const sizeOf = async (key: string) => (await getObjectStore().stat(key))!.size;

/** An object at a key of the library's shape that no row names, last changed `ageMs` ago. */
async function unused(kind: "blob" | "list", seed: string, ageMs = 25 * HOUR, shard?: string) {
  const h = shard ? shard + sha(seed).slice(2) : sha(seed);
  const key = kind === "blob" ? skillBlobKey(h) : skillManifestKey(h);
  await getObjectStore().put(key, kind === "blob" ? seed : "{}", kind === "blob" ? OCTET : "application/json");
  setAge(key, ageMs);
  return key;
}

test("the numbers leave room: what a writer may lean on is never old enough to be removed", () => {
  const ONE_REQUEST = HOUR;   // the deploy caps a request at one hour
  assert.ok(blobs.REUSE_FRESH_MS + ONE_REQUEST + gc.SWEEP_MAX_MS < gc.SWEEP_GRACE_MS);
  assert.equal(gc.SWEEP_GRACE_MS, SKILL_LIMITS.gcGraceHours * HOUR);
});

test("a purged skill's files leave the bucket once they are a day old; shared, live and restorable ones stay", async () => {
  const shared = "bytes that two skills share";
  const live = await svc.finalizeVersion({ name: "sw-live", who: YOU, files: await stage({ "SKILL.md": md("sw-live"), "shared.bin": shared }) });
  const goner = await svc.finalizeVersion({ name: "sw-gone", who: YOU, files: await stage({ "SKILL.md": md("sw-gone"), "shared.bin": shared, "only.bin": "bytes only the purged skill had" }) });
  const binned = await svc.finalizeVersion({ name: "sw-bin", who: YOU, files: await stage({ "SKILL.md": md("sw-bin"), "kept.bin": "bytes of a skill that can still be restored" }) });
  await deletedAgo("sw-gone", 31 * DAY);
  await deletedAgo("sw-bin", 5 * DAY);
  const k = {
    liveMd: skillBlobKey(sha(md("sw-live"))), shared: skillBlobKey(sha(shared)), liveList: skillManifestKey(live.version.digest),
    goneMd: skillBlobKey(sha(md("sw-gone"))), only: skillBlobKey(sha("bytes only the purged skill had")), goneList: skillManifestKey(goner.version.digest),
    binMd: skillBlobKey(sha(md("sw-bin"))), kept: skillBlobKey(sha("bytes of a skill that can still be restored")), binList: skillManifestKey(binned.version.digest),
  };

  // The run that purges the rows: the files are minutes old, so every one of them stays.
  const before = await keysNow();
  const first = await runHousekeeping();
  assert.equal(await rowOf("sw-gone"), null);
  assert.equal(first.skills?.error, undefined);
  assert.deepEqual([first.skills?.files, first.skills?.bytes, first.skills?.sweep], [0, 0, "done"]);
  assert.deepEqual(await keysNow(), before, "nothing leaves the bucket on the day it stopped being used");

  // A day later. Every file of the three skills is old now, used or not.
  for (const key of Object.values(k)) setAge(key, 25 * HOUR);
  const weight = (await sizeOf(k.goneMd)) + (await sizeOf(k.only)) + (await sizeOf(k.goneList));
  const r = await gc.sweepSkillBytes();
  assert.deepEqual(r, { files: 3, bytes: weight, state: "done", errors: [] });
  assert.deepEqual(gone(before, await keysNow()), [k.goneMd, k.only, k.goneList].sort(), "exactly the purged skill's own files, and nothing else");

  // The skill in the bin comes back whole.
  await svc.restoreSkill("sw-bin", YOU);
  assert.equal((await blobs.loadManifest(binned.version.digest)).files.length, 2);
  const keptText = "bytes of a skill that can still be restored";
  assert.equal((await blobs.readBlob({ sha256: sha(keptText), size: Buffer.byteLength(keptText) })).toString("utf8"), keptText);
  const audit = await (await getDocStore()).query<{ event: string; actor: string; detail: string }>(AUDIT, { where: [["event", "==", "skill.sweep"]], limit: 50 });
  assert.deepEqual(audit.map((a) => [a.actor, a.detail]), [["housekeeping", `3 unused files, ${weight} bytes`]]);
});

test("a file that a writer touched after the listing is not removed", async () => {
  const real = getObjectStore();
  const victim = await unused("blob", "about to be reused by an upload");
  let touched = false;
  const between = {
    list: async (prefix: string, limit?: number) => {
      const page = await real.list(prefix, limit);
      if (page.some((l) => l.key === victim)) { touched = await real.touch(victim); }   // a writer claims it right here
      return page;
    },
    deleteIfOlder: (key: string, before: string) => real.deleteIfOlder(key, before),
  };
  const r = await gc.sweepSkillBytes({ store: between as never });
  assert.ok(touched, "the listing saw it old");
  assert.deepEqual(r, { files: 0, bytes: 0, state: "done", errors: [] });
  assert.ok(await real.stat(victim), "it is still there for the version that is about to name it");
  // Left alone for a day, it goes like any other unused file.
  setAge(victim, 25 * HOUR);
  assert.equal((await gc.sweepSkillBytes()).files, 1);
  assert.equal(await real.stat(victim), null);
});

test("when a version's file list cannot be read, nothing at all is removed", async () => {
  const store = getObjectStore();
  const docs = await getDocStore();
  const made = await svc.finalizeVersion({ name: "sw-broken", who: YOU, files: await stage({ "SKILL.md": md("sw-broken"), "data.bin": "a file only this version names" }) });
  const listKey = skillManifestKey(made.version.digest);
  const listText = (await store.get(listKey))!;
  const dataKey = skillBlobKey(sha("a file only this version names"));
  setAge(dataKey, 25 * HOUR);
  const stray = await unused("blob", "nothing names this one");

  // The list is gone from the bucket: which files that version uses can no longer be known.
  await store.delete(listKey);
  let r = await gc.sweepSkillBytes();
  assert.deepEqual([r.files, r.state], [0, "skipped"]);
  assert.match(r.errors[0], /^no unused file was removed: the file list of version 1 of "sw-broken" could not be read/);
  assert.ok(await store.stat(dataKey), "the file that version may still use is kept");
  assert.ok(await store.stat(stray), "and so is everything else");

  // The same for a list that is there but is not a file list.
  await store.put(listKey, "not json", "application/json");
  r = await gc.sweepSkillBytes();
  assert.deepEqual([r.files, r.state, r.errors.length], [0, "skipped", 1]);

  // And for a version row that names no list.
  await store.put(listKey, listText, "application/json");
  await docs.patch(skillVersions("sw-broken"), seqId(1), { digest: "" });
  r = await gc.sweepSkillBytes();
  assert.deepEqual([r.files, r.state], [0, "skipped"]);
  assert.match(r.errors[0], /version 1 of "sw-broken" does not say which file list it uses/);
  // The whole run says so, and the scheduler's route answers 500 for it.
  const report = await runHousekeeping();
  assert.match(report.skills?.error ?? "", /^no unused file was removed/);
  assert.equal(report.skills?.sweep, "skipped");

  // Put right, the picture is whole again: the stray file goes, the used one stays.
  await docs.patch(skillVersions("sw-broken"), seqId(1), { digest: made.version.digest });
  r = await gc.sweepSkillBytes();
  assert.deepEqual([r.files, r.state, r.errors], [1, "done", []]);
  assert.equal(await store.stat(stray), null);
  assert.ok(await store.stat(dataKey));
});

test("a database that fails halfway through the rows removes nothing", async () => {
  const docs = await getDocStore();
  const stray = await unused("list", "an unused list, a day old");
  const query = docs.query;
  let asked = 0;
  docs.query = (async (coll: string, q?: Parameters<typeof query>[1]) => {
    if (coll.startsWith("skillVersions/") && ++asked === 3) throw new Error("the store is briefly down");
    return query.call(docs, coll, q);
  }) as typeof docs.query;
  try {
    const r = await gc.sweepSkillBytes();
    assert.deepEqual([r.files, r.state, r.errors], [0, "skipped", ["no unused file was removed: the store is briefly down"]]);
  } finally {
    docs.query = query;
  }
  assert.ok(await getObjectStore().stat(stray));
  assert.equal((await gc.sweepSkillBytes()).files, 1);
});

test("with no version recorded at all, nothing is removed: an empty library is what a wrong database looks like", async () => {
  const docs = await getDocStore();
  const stray = await unused("blob", "every file looks unused to an empty database");
  const query = docs.query;
  docs.query = (async (coll: string, q?: Parameters<typeof query>[1]) => (coll === SKILLS ? [] : query.call(docs, coll, q))) as typeof docs.query;
  try {
    assert.deepEqual(await gc.sweepSkillBytes(), { files: 0, bytes: 0, state: "skipped", errors: [] });
  } finally {
    docs.query = query;
  }
  assert.ok(await getObjectStore().stat(stray));
  assert.equal((await gc.sweepSkillBytes()).files, 1);
});

test("only keys of the library's own shape are ever removed", async () => {
  const store = getObjectStore();
  const h = sha("a name of the right length");
  const notOurs = [
    "skills/blobs/ab/README.txt",
    `skills/blobs/ab/${h}`,                         // a hash filed in the wrong folder
    `${skillBlobKey(h)}.part`,                      // what an adapter leaves while it writes
    `skills/manifests/${h}.json.bak`,
    `skills/manifests/${h}`,
    `skills/staging/${"A".repeat(24)}/notes.txt`,
    "skills/staging/short/files.json",
  ];
  for (const key of notOurs) { await store.put(key, "x", OCTET); setAge(key, 60 * DAY); }
  assert.deepEqual(await gc.sweepSkillBytes(), { files: 0, bytes: 0, state: "done", errors: [] });
  for (const key of notOurs) assert.ok(await store.stat(key), `${key} was left alone`);
  for (const key of notOurs) await store.delete(key);
});

test("what an upload left behind when its row vanished is removed after a day; an upload that still has its row is not", async () => {
  const store = getObjectStore();
  const docs = await getDocStore();
  const h = sha("a staged file");
  const lost = "L".repeat(24), open = "O".repeat(24), fresh = "F".repeat(24);
  const lostKeys = [`skills/staging/${lost}/${h}`, `skills/staging/${lost}/${h}.p0001`, `skills/staging/${lost}/${h}.ok`, `skills/staging/${lost}/files.json`];
  const openKey = `skills/staging/${open}/${h}`;
  const freshKey = `skills/staging/${fresh}/${h}`;
  for (const key of [...lostKeys, openKey, freshKey]) await store.put(key, "staged", OCTET);
  for (const key of [...lostKeys, openKey]) setAge(key, 26 * HOUR);
  await docs.set(SKILL_UPLOADS, open, { owner: "t:tok_ci", name: "whatever", expiresAt: new Date(Date.now() + HOUR).toISOString() });
  try {
    const r = await gc.sweepSkillBytes();
    assert.deepEqual([r.files, r.bytes, r.state, r.errors], [4, 24, "done", []]);
    for (const key of lostKeys) assert.equal(await store.stat(key), null);
    assert.ok(await store.stat(openKey), "its row exists: closing it is the upload sweep's job");
    assert.ok(await store.stat(freshKey), "minutes old: an upload may be writing it right now");
  } finally {
    await docs.delete(SKILL_UPLOADS, open);
    await store.delete(openKey);
    await store.delete(freshKey);
  }
});

test("a listing that comes back full is asked again in narrower pieces, so nothing is missed", async () => {
  const store = getObjectStore();
  const lists: string[] = [];
  for (let i = 0; i < 12; i++) lists.push(await unused("list", `unused list ${i}`));
  const crowd: string[] = [];
  for (let i = 0; i < 9; i++) crowd.push(await unused("blob", `nine files in one folder ${i}`, 25 * HOUR, "ab"));
  const before = await keysNow();
  const asked: string[] = [];
  const counting = {
    list: (prefix: string, limit?: number) => { asked.push(prefix); return store.list(prefix, limit); },
    deleteIfOlder: (key: string, b: string) => store.deleteIfOlder(key, b),
  };
  const r = await gc.sweepSkillBytes({ listLimit: 2, store: counting as never });
  assert.deepEqual([r.files, r.state, r.errors], [21, "done", []]);
  assert.deepEqual(gone(before, await keysNow()), [...lists, ...crowd].sort(), "every unused one, and only those");
  assert.ok(asked.includes("skills/blobs/ab/ab"), "a folder is first asked for whole");
  assert.ok(asked.some((p) => /^skills\/blobs\/ab\/ab[0-9a-f]$/.test(p)), "then in sixteen pieces");
  assert.ok(asked.some((p) => /^skills\/manifests\/[0-9a-f]$/.test(p)));
});

test("a run that is out of time stops, and the next run carries on where it stopped", async () => {
  const store = getObjectStore();
  const docs = await getDocStore();
  const cursor = async () => (await docs.get<{ next: number }>(SETTINGS, "skillsSweep"))?.next ?? 0;
  assert.equal(await cursor(), 0);
  const list = await unused("list", "an unused list for the budget test");
  const blob = await unused("blob", "an unused file for the budget test", 25 * HOUR, "fe");

  // No time at all: the first part (the file lists) is still looked at, so every run gets somewhere.
  let r = await gc.sweepSkillBytes({ budgetMs: 0 });
  assert.deepEqual([r.files, r.state, r.errors], [1, "partial", []]);
  assert.equal(await store.stat(list), null);
  assert.ok(await store.stat(blob));
  assert.equal(await cursor(), 1);
  // Again no time: the NEXT part this time (staging), not the first one again.
  r = await gc.sweepSkillBytes({ budgetMs: 0 });
  assert.deepEqual([r.files, r.state], [0, "partial"]);
  assert.equal(await cursor(), 2);
  // With time, the run goes all the way round from where it was.
  r = await gc.sweepSkillBytes();
  assert.deepEqual([r.files, r.state], [1, "done"]);
  assert.equal(await store.stat(blob), null);
  assert.equal(await cursor(), 0);
});

test("an hour after it read the rows, a run deletes nothing more", async () => {
  const store = getObjectStore();
  const list = await unused("list", "an unused list for the one-hour test");
  const base = Date.now();
  let calls = 0;
  // The rows were read at `base`; by the time the first delete comes up, an hour has gone by.
  const clock = () => (++calls <= 2 ? base : base + gc.SWEEP_MAX_MS);
  const r = await gc.sweepSkillBytes({ clock });
  assert.deepEqual([r.files, r.state, r.errors], [0, "partial", []]);
  assert.ok(await store.stat(list), "the picture was an hour old, so it was not acted on");
  assert.equal((await gc.sweepSkillBytes()).files, 1);
});

test("a name left with version rows but no skill can still be used after its file list was removed", async () => {
  const docs = await getDocStore();
  // What an interrupted first upload leaves: a version row, no skill row. Nothing lists it, so
  // the sweep removed its file list long ago.
  const lostDigest = sha("the file list of an upload that never finished");
  await docs.create(skillVersions("half-made"), seqId(1), {
    seq: 1, digest: lostDigest, label: "v1", title: "half-made", description: "x", files: 1, bytes: 1, note: "", state: "pending",
    flags: [], flagPaths: [], changes: { added: 1, changed: 0, removed: 0 }, createdAt: new Date(Date.now() - 3 * DAY).toISOString(), createdBy: "Asha", by: "you",
  });
  const r = await push("half-made");
  assert.equal(r.version.seq, 2, "the number the leftover took is not reused");
  assert.equal(r.unchanged, false);

  // With a skill row, a file list that cannot be read is a fault, and is reported as one.
  await push("whole-one");
  const waiting = await svc.finalizeVersion({
    name: "whole-one", who: { by: "ai", name: "Claude", userId: null, owner: false },
    files: await stage({ "SKILL.md": md("whole-one", "A second version, proposed by Claude."), "reference/guide.md": "# Guide to whole-one\n" }),
  });
  assert.equal(waiting.published, false, "a version that arrives with a token waits for the owner");
  await getObjectStore().delete(skillManifestKey(waiting.version.digest));
  await refuses(() => push("whole-one", "A third version."), "no_version");
});

test("the pool runs at most so many at once, and its first failure stops new starts", async () => {
  let inFlight = 0, most = 0;
  const done: number[] = [];
  await eachLimit([1, 2, 3, 4, 5, 6, 7, 8, 9], 3, async (n) => {
    most = Math.max(most, ++inFlight);
    await new Promise((res) => setTimeout(res, 5));
    inFlight--;
    done.push(n);
  });
  assert.equal(most, 3);
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await eachLimit([], 4, async () => { throw new Error("never called"); });

  const started: number[] = [];
  await assert.rejects(
    () => eachLimit([1, 2, 3, 4, 5, 6], 2, async (n) => { started.push(n); await new Promise((res) => setTimeout(res, 5)); if (n === 2) throw new Error("the second one failed"); }),
    /the second one failed/,
  );
  assert.ok(started.length < 6, "nothing new was started after the failure");
});

/* ── checking many files at once (missingBlobs in lib/skills/blobs.ts) ───────────────────────── */

/** The real store, counting its look-ups and how many are in flight together. */
function watched(delayMs = 0) {
  const real = getObjectStore();
  const stats: string[] = [];
  const touches: string[] = [];
  let inFlight = 0, most = 0;
  const store = {
    stat: async (key: string) => {
      stats.push(key);
      most = Math.max(most, ++inFlight);
      if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
      try { return await real.stat(key); } finally { inFlight--; }
    },
    touch: async (key: string) => { touches.push(key); return real.touch(key); },
  };
  return { store, stats, touches, most: () => most };
}

test("missingBlobs: each content once, in the order given; the empty file is never looked up; an old file is claimed", async () => {
  const store = getObjectStore();
  const f = (text: string, p = text) => ({ path: p, size: Buffer.byteLength(text), sha256: sha(text) });
  for (const text of ["mb here", "mb here but old"]) await store.put(skillBlobKey(sha(text)), text, OCTET);
  setAge(skillBlobKey(sha("mb here but old")), 48 * HOUR);
  const empty = { path: "empty.txt", size: 0, sha256: EMPTY_SHA256 };
  const files = [f("mb here"), f("mb not here"), empty, f("mb here but old"), f("mb not here", "a/second/path"), f("mb also not here")];

  const w = watched();
  const lacking = await blobs.missingBlobs(files, w.store);
  assert.deepEqual(lacking.map((x) => x.path), ["mb not here", "mb also not here"], "what is missing, once each, in list order");
  assert.equal(lacking[0], files[1], "the caller's own entries come back, not copies");
  assert.deepEqual(w.stats.slice().sort(), ["mb here", "mb not here", "mb here but old", "mb also not here"].map((t) => skillBlobKey(sha(t))).sort(), "one look-up per content");
  assert.ok(!w.stats.includes(skillBlobKey(EMPTY_SHA256)));
  assert.deepEqual(w.touches, [skillBlobKey(sha("mb here but old"))], "the old file that will be reused was made young");
  assert.ok(ageOf(skillBlobKey(sha("mb here but old"))) < 60_000);

  // The same content at another size is another question, not a repeat.
  const lied = await blobs.missingBlobs([f("mb here"), { path: "wrong-size", size: 999, sha256: sha("mb here") }]);
  assert.deepEqual(lied.map((x) => x.path), ["wrong-size"]);
});

test("missingBlobs looks several files up at once, never more than its limit", async () => {
  const files = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}`, size: 9, sha256: sha(`mb many ${i}`) }));
  const w = watched(4);
  assert.equal((await blobs.missingBlobs(files, w.store)).length, 60);
  assert.ok(w.most() > 1, "one at a time is what made a large skill slow");
  assert.ok(w.most() <= blobs.CHECKS_AT_ONCE, `${w.most()} look-ups were in flight`);
});

test("a look-up that fails is an error, never a yes", async () => {
  const files = Array.from({ length: 5 }, (_, i) => ({ path: `g${i}`, size: 9, sha256: sha(`mb failing ${i}`) }));
  const failing = {
    stat: async (key: string) => { if (key === skillBlobKey(files[3].sha256)) throw new Error("the bucket is briefly down"); return null; },
    touch: async () => false,
  };
  await assert.rejects(() => blobs.missingBlobs(files, failing), /the bucket is briefly down/);
});

test("a version with several files missing names all of them at once; an upload is told what to send in list order", async () => {
  const texts = ["SKILL.md", "one.bin", "two.bin", "three.bin"];
  const list = texts.map((p) => ({ path: p, content: p === "SKILL.md" ? md("names-all") : `names-all ${p}` }))
    .map(({ path: p, content }) => ({ path: p, size: Buffer.byteLength(content), sha256: sha(content), content }));
  const store = getObjectStore();
  for (const x of list.filter((x) => x.path === "SKILL.md" || x.path === "two.bin")) await store.put(skillBlobKey(x.sha256), x.content, OCTET);
  const checked = checkManifestFiles(list.map(({ path: p, size, sha256 }) => ({ path: p, size, sha256 })));
  if (!checked.ok) throw new Error(checked.message);
  await assert.rejects(() => svc.finalizeVersion({ name: "names-all", files: checked.files, who: YOU }), (e: unknown) => {
    assert.ok(e instanceof SkillError);
    assert.equal(e.code, "incomplete");
    const want = list.filter((x) => x.path === "one.bin" || x.path === "three.bin").map((x) => x.sha256).sort();
    assert.deepEqual((e.extra.missing ?? []).map((m: { sha256: string }) => m.sha256).sort(), want);
    return true;
  });
  const s = await up.startUpload({ name: "names-all", files: checked.files }, "t:tok_ci");
  if (s.unchanged) throw new Error("unreachable");
  const inListOrder = checked.files.filter((x) => x.path === "one.bin" || x.path === "three.bin").map((x) => x.sha256);
  assert.deepEqual(s.missing.map((m) => m.sha256), inListOrder);
  await up.cancelUpload(s.uploadId, "t:tok_ci");
});
