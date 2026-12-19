import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The skills library's rules, driven through the real service on the in-memory document store and
  the on-disk object store.

  >>> WHY these tests exist: a skill is instructions Claude follows on every device that installs
  it. The promises below are the ones that keep a leaked token, or a model that was talked into
  something, from changing those instructions: a token's version waits, a read-only caller never
  sees a waiting version, and "update all" does not wave through a version that needs a look.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-service-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skills";
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_SKILLS_QUOTA_MB;

const { getObjectStore, getDocStore, resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { SKILLS, skillVersions } = await import("../src/lib/store/collections");
const contract = await import("../src/lib/skills/contract");
const svc = await import("../src/lib/skills/service");
const { checkManifestFiles, skillBlobKey, seqId, SkillError, SKILL_LIMITS } = contract;

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const YOU = { by: "you" as const, name: "Asha", userId: "u_owner", owner: true };
const AI = { by: "ai" as const, name: "ci key", userId: "u_member", owner: false };
const WRITER = { canWrite: true, canPublish: true };
const TOKEN = { canWrite: true, canPublish: false };
const READER = { canWrite: false, canPublish: false };

const md = (name: string, extra = "", body = "Follow the steps.") =>
  `---\nname: ${name}\ndescription: Use when testing the ${name} skill.\n${extra}---\n# ${name}\n\n${body}\n`;

/** Put each file's bytes in the bucket by hash (what an upload session does) and return the checked list. */
async function stage(files: Record<string, string | Buffer>) {
  const store = getObjectStore();
  const list = [];
  for (const [p, content] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (bytes.length) await store.put(skillBlobKey(sha256), bytes, "application/octet-stream");
    list.push({ path: p, size: bytes.length, sha256 });
  }
  const checked = checkManifestFiles(list);
  assert.ok(checked.ok, checked.ok ? "" : checked.message);
  return checked.files;
}

const push = async (name: string, files: Record<string, string | Buffer>, who: typeof YOU | typeof AI = YOU, note?: string) =>
  svc.finalizeVersion({ name, files: await stage(files), who, note });

async function refuses(fn: () => Promise<unknown>, code: string) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof SkillError, `expected a SkillError, got ${String(e)}`);
    assert.equal(e.code, code);
    return true;
  });
}

test("a person's first upload is published at once; the same files again change nothing", async () => {
  const r = await push("alpha", { "SKILL.md": md("alpha"), "reference/guide.md": "# Guide\n", "empty.txt": "" }, YOU, "first  cut\n");
  assert.equal(r.published, true);
  assert.equal(r.unchanged, false);
  assert.equal(r.version.seq, 1);
  assert.equal(r.version.state, "published");
  assert.equal(r.version.note, "first cut");
  assert.deepEqual(r.version.changes, { added: 3, changed: 0, removed: 0 });
  assert.equal(r.skill.published?.seq, 1);
  assert.equal(r.skill.pending, null);
  assert.equal(r.skill.title, "alpha");
  assert.equal(r.skill.files, 3);

  const again = await push("alpha", { "SKILL.md": md("alpha"), "reference/guide.md": "# Guide\n", "empty.txt": "" });
  assert.equal(again.unchanged, true);
  assert.equal(again.version.seq, 1);
  assert.equal((await svc.skillDetail("alpha", undefined, WRITER)).versions.length, 1);
});

test("a token's version waits: nothing a reader sees changes until the owner publishes it", async () => {
  const r = await push("alpha", { "SKILL.md": md("alpha", "", "Changed by a token."), "reference/guide.md": "# Guide\n" }, AI);
  assert.equal(r.published, false, "a token never publishes by arriving");
  assert.equal(r.version.state, "pending");
  assert.equal(r.version.seq, 2);
  assert.deepEqual(r.version.changes, { added: 0, changed: 1, removed: 1 });
  assert.equal(r.skill.published?.seq, 1);
  assert.equal(r.skill.pending?.seq, 2);

  // A read-only caller: the published text, no hint of the proposal, and no way to ask for it by number.
  const seen = await svc.skillDetail("alpha", undefined, READER);
  assert.equal(seen.shown?.seq, 1);
  assert.match(seen.skillMd, /Follow the steps\./);
  assert.equal(seen.skill.pending, null);
  assert.equal(seen.versions.length, 1);
  await refuses(() => svc.skillDetail("alpha", 2, READER), "no_version");
  const list = await svc.listSkills({}, READER);
  assert.equal(list.skills[0].pending, null);
  assert.equal(list.totals.pending, 0);
  assert.equal(list.canPublish, false);

  // A caller who may write sees the proposal — and what the published version still is.
  const review = await svc.skillDetail("alpha", 2, TOKEN);
  assert.match(review.skillMd, /Changed by a token\./);
  assert.equal(review.canPublish, false);
  assert.equal((await svc.listSkills({ state: "pending" }, WRITER)).skills.length, 1);

  // The service refuses a token even if a route forgot to.
  await assert.rejects(() => svc.publishVersion("alpha", 2, AI), /only the owner/);
  await assert.rejects(() => svc.publishAll(AI), /only the owner/);
  await assert.rejects(() => svc.deleteSkill("alpha", AI), /only the owner/);

  const done = await svc.publishVersion("alpha", 2, YOU);
  assert.equal(done.published?.seq, 2);
  assert.equal(done.pending, null);
  const after = await svc.skillDetail("alpha", undefined, READER);
  assert.match(after.skillMd, /Changed by a token\./);
  assert.equal(after.files.length, 2);
  const rows = (await svc.skillDetail("alpha", undefined, WRITER)).versions;
  assert.deepEqual(rows.map((v) => [v.seq, v.state]), [[2, "published"], [1, "superseded"]]);
});

test("going back: a person republishes an older version and devices are offered it", async () => {
  const back = await svc.publishVersion("alpha", 1, YOU);
  assert.equal(back.published?.seq, 1);
  const rows = (await svc.skillDetail("alpha", undefined, WRITER)).versions;
  assert.deepEqual(rows.map((v) => [v.seq, v.state]), [[2, "superseded"], [1, "published"]]);
  assert.match((await svc.skillDetail("alpha", undefined, READER)).skillMd, /Follow the steps\./);
});

test("a skill that only a token has pushed does not exist for a reader", async () => {
  const r = await push("beta", { "SKILL.md": md("beta") }, AI);
  assert.equal(r.published, false);
  await refuses(() => svc.skillDetail("beta", undefined, READER), "not_found");
  await refuses(() => svc.skillDetail("beta", 1, READER), "not_found");
  assert.ok(!(await svc.listSkills({}, READER)).skills.some((s) => s.name === "beta"));
  assert.ok((await svc.listSkills({}, WRITER)).skills.some((s) => s.name === "beta"));
  assert.equal((await svc.skillDetail("beta", undefined, TOKEN)).shown?.seq, 1);
});

test("a person's version with a blocking flag waits too, and 'update all' leaves it for a look", async () => {
  // gamma pre-approves tools; delta is plain. Both come from a token so both are waiting.
  const g = await push("gamma", { "SKILL.md": md("gamma", "allowed-tools: Bash(git:*)\n") }, YOU);
  assert.deepEqual(g.flags, ["tools"]);
  assert.equal(g.published, false, "a person's own upload is held when it pre-approves tools");
  await push("delta", { "SKILL.md": md("delta"), "scripts/run.sh": "#!/bin/sh\necho hi\n" }, AI);

  const all = await svc.publishAll(YOU);
  assert.deepEqual(all.published.map((p) => p.name).sort(), ["beta", "delta"]);
  assert.deepEqual(all.needsReview.map((p) => [p.name, p.flags]), [["gamma", ["tools"]]]);
  assert.equal((await svc.listSkills({ state: "pending" }, WRITER)).skills.length, 1);

  // Looked at, and published one by one.
  assert.equal((await svc.publishVersion("gamma", 1, YOU)).published?.seq, 1);
  assert.deepEqual((await svc.publishAll(YOU)), { published: [], needsReview: [] });
  assert.deepEqual((await svc.skillDetail("delta", undefined, READER)).versions[0].flags, ["scripts"]);
});

test("a file that looks like it holds a credential flags the version, by path only", async () => {
  const token = ["gh", "p_", "a".repeat(36)].join("");   // built from pieces: no secret-shaped literal in the repo
  const r = await push("epsilon", { "SKILL.md": md("epsilon"), "notes/setup.md": `export GITHUB_TOKEN=${token}\n`, "big.bin": Buffer.alloc(64, 1) }, YOU);
  assert.deepEqual(r.flags, ["secret"]);
  assert.deepEqual(r.version.flagPaths, ["notes/setup.md"]);
  assert.equal(r.published, false);
  assert.ok(!JSON.stringify(r).includes(token), "the value itself is never stored or returned");

  // The next version leaves that file untouched: its answer is carried over, not lost.
  const next = await push("epsilon", { "SKILL.md": md("epsilon", "", "Second."), "notes/setup.md": `export GITHUB_TOKEN=${token}\n` }, YOU);
  assert.deepEqual(next.version.flagPaths, ["notes/setup.md"]);
  // Removing it clears the flag, and a person's clean version goes live at once.
  const clean = await push("epsilon", { "SKILL.md": md("epsilon", "", "Third.") }, YOU);
  assert.deepEqual(clean.flags, []);
  assert.equal(clean.published, true);
  assert.deepEqual((await svc.skillDetail("epsilon", undefined, WRITER)).versions.map((v) => v.state), ["published", "superseded", "superseded"]);
});

test("a SKILL.md that breaks the rules is refused with every reason, and nothing is stored", async () => {
  await assert.rejects(() => push("zeta", { "SKILL.md": "---\nname: other\n---\nbody\n" }), (e: unknown) => {
    assert.ok(e instanceof SkillError);
    assert.equal(e.code, "skill_content");
    assert.equal(e.status, 422);
    const reasons = (e.body() as { reasons?: string[] }).reasons ?? [];
    assert.ok(reasons.length >= 2, "both the name and the missing description are reported");
    return true;
  });
  await refuses(() => svc.skillDetail("zeta", undefined, WRITER), "not_found");
  // No SKILL.md: the file list itself is refused, before anything reaches the service.
  const noMd = checkManifestFiles([{ path: "README.md", size: 3, sha256: "cd".repeat(32) }]);
  assert.equal(noMd.ok, false);
  assert.equal(noMd.ok ? "" : noMd.code, "bad_manifest");
  await refuses(() => push("Not A Name", { "SKILL.md": md("x") }), "bad_name");
  // A file list that names bytes nobody uploaded.
  const files = await stage({ "SKILL.md": md("zeta") });
  await refuses(() => svc.finalizeVersion({ name: "zeta", who: YOU, files: [...files, { path: "missing.bin", size: 9, sha256: "ab".repeat(32) }] }), "incomplete");
  assert.equal(await (await getDocStore()).get(SKILLS, "zeta"), null);
});

test("reject: a waiting version is turned down and the skill goes back to having nothing waiting", async () => {
  await push("alpha", { "SKILL.md": md("alpha", "", "A proposal nobody wants.") }, AI);
  const before = await svc.skillDetail("alpha", undefined, WRITER);
  const seq = before.skill.pending!.seq;
  await assert.rejects(() => svc.rejectVersion("alpha", seq, AI), /only the owner/);
  const r = await svc.rejectVersion("alpha", seq, YOU);
  assert.equal(r.pending, null);
  assert.equal(r.published?.seq, 1);
  await refuses(() => svc.rejectVersion("alpha", seq, YOU), "conflict");
  await refuses(() => svc.rejectVersion("alpha", 999, YOU), "no_version");
});

test("tags and auto-install are a person's settings; bad values are refused", async () => {
  const s = await svc.patchSkill("alpha", { tags: ["Review", "docs"], autoInstall: true }, YOU);
  assert.deepEqual(s.tags, ["review", "docs"]);
  assert.equal(s.autoInstall, true);
  await refuses(() => svc.patchSkill("alpha", { tags: "docs" }, YOU), "bad_request");
  await refuses(() => svc.patchSkill("alpha", { autoInstall: "yes" }, YOU), "bad_request");
  await assert.rejects(() => svc.patchSkill("alpha", { autoInstall: false }, AI), /only the owner/);
  assert.equal((await svc.listSkills({ tag: "docs" }, READER)).skills.length, 1);
  assert.equal((await svc.listSkills({ q: "ALPHA" }, READER)).skills.length, 1);
  assert.equal((await svc.listSkills({ q: "nothing-like-this" }, READER)).skills.length, 0);
});

test("delete hides a skill everywhere at once; restore brings it back; the name is not reusable meanwhile", async () => {
  await svc.deleteSkill("delta", YOU);
  await refuses(() => svc.skillDetail("delta", undefined, WRITER), "not_found");
  assert.ok(!(await svc.listSkills({}, WRITER)).skills.some((s) => s.name === "delta"));
  await refuses(() => svc.publishVersion("delta", 1, YOU), "not_found");
  await refuses(() => push("delta", { "SKILL.md": md("delta", "", "Someone reusing the name.") }, AI), "conflict");

  const back = await svc.restoreSkill("delta", YOU);
  assert.equal(back.published?.seq, 1);
  assert.equal(back.deletedAt, undefined);
  assert.equal((await svc.skillDetail("delta", undefined, READER)).shown?.seq, 1);
  await refuses(() => svc.restoreSkill("delta", YOU), "not_found");

  // Past the 30 days it cannot be restored.
  await svc.deleteSkill("delta", YOU);
  const old = new Date(Date.now() - (SKILL_LIMITS.deletedDays + 1) * 86_400_000).toISOString();
  await (await getDocStore()).patch(SKILLS, "delta", { deletedAt: old });
  await refuses(() => svc.restoreSkill("delta", YOU), "not_found");
});

test("old versions are pruned past the limit, but never the published one", async () => {
  await push("eta", { "SKILL.md": md("eta", "", "v1") }, YOU);
  for (let i = 2; i <= SKILL_LIMITS.versionsKept + 3; i++) await push("eta", { "SKILL.md": md("eta", "", `v${i}`) }, AI);
  const docs = await getDocStore();
  const rows = await docs.query<{ seq: number; state: string }>(skillVersions("eta"), { limit: 500 });
  assert.equal(rows.length, SKILL_LIMITS.versionsKept);
  assert.equal(rows[0].seq, 1, "the published version is kept though it is the oldest");
  assert.equal(rows[0].state, "published");
  assert.equal(rows.at(-1)!.seq, SKILL_LIMITS.versionsKept + 3);
  assert.equal(await docs.get(skillVersions("eta"), seqId(2)), null);
  const s = (await svc.skillDetail("eta", undefined, WRITER)).skill;
  assert.equal(s.versions, SKILL_LIMITS.versionsKept);
  assert.equal(s.pending?.seq, SKILL_LIMITS.versionsKept + 3);
});

test("the library's total size has a ceiling", async () => {
  process.env.PHD_SKILLS_QUOTA_MB = "1";
  resetConfigCache();
  try {
    await refuses(() => push("theta", { "SKILL.md": md("theta"), "big.bin": Buffer.alloc(1_100_000, 7) }, YOU), "quota");
    assert.equal(await (await getDocStore()).get(SKILLS, "theta"), null);
  } finally {
    delete process.env.PHD_SKILLS_QUOTA_MB;
    resetConfigCache();
  }
});

/* The standard checks added on 20 Dec 2026: links to files the skill does not hold. */
const MEMBER = { by: "you" as const, name: "Ravi", userId: "u_member", owner: false };

test("a version whose SKILL.md or index.md sends Claude to a file that is not there is flagged, named, and not held back", async () => {
  const index = [
    "| Topic | File | What it answers |", "|---|---|---|",
    "| Routing | `topics/routing.md` | how a URL finds a page |",
    "| Caching | [caching](topics/caching.md) | when a page is rebuilt |",
    "| Start | learn/01-start-here.md | the first hour |",
  ].join("\n");
  const r = await push("links-skill", {
    "SKILL.md": md("links-skill", "", "Read index.md first. See [the API](reference/api.md) and [Next.js](https://nextjs.org/docs)."),
    "index.md": index,
    "topics/routing.md": "# Routing\n",
  }, YOU, "first");
  assert.deepEqual(r.flags, ["links"]);
  assert.equal(r.published, true, "a broken link is noted for the reader; it does not hold the owner's upload back");
  assert.deepEqual(r.version.missingLinks, ["reference/api.md", "topics/caching.md", "learn/01-start-here.md"]);
  // Fixed: the three files are added and the flag is gone.
  const fixed = await push("links-skill", {
    "SKILL.md": md("links-skill", "", "Read index.md first. See [the API](reference/api.md) and [Next.js](https://nextjs.org/docs)."),
    "index.md": index, "topics/routing.md": "# Routing\n", "topics/caching.md": "# Caching\n", "learn/01-start-here.md": "# Start\n", "reference/api.md": "# API\n",
  }, YOU, "added the missing files");
  assert.deepEqual(fixed.flags, []);
  assert.equal(fixed.version.missingLinks, undefined);
});

test("what a request says of itself is on the skill's row: the note, who sent it, how much it changes", async () => {
  await push("req-skill", { "SKILL.md": md("req-skill"), "a.md": "one\n" }, YOU, "first");
  const asked = await push("req-skill", { "SKILL.md": md("req-skill"), "a.md": "two\n", "b.md": "new\n" }, MEMBER, "Corrected step 2; added b, from the team wiki");
  assert.equal(asked.published, false, "a member's change waits for the owner");
  const row = (await svc.listSkills({ state: "pending" }, WRITER)).skills.find((x) => x.name === "req-skill")!;
  assert.equal(row.pending?.note, "Corrected step 2; added b, from the team wiki");
  assert.equal(row.pending?.from, "you");
  assert.equal(row.pending?.by, "Ravi");
  assert.deepEqual(row.pending?.changes, { added: 1, changed: 1, removed: 0 });
  // A reader is told nothing of it.
  assert.equal((await svc.listSkills({}, READER)).skills.find((x) => x.name === "req-skill")?.pending, null);
  // A member cannot publish it through the service either (the second lock behind the routes).
  await assert.rejects(() => svc.publishVersion("req-skill", asked.version.seq, MEMBER), /only the owner/);
  await assert.rejects(() => svc.publishAll(MEMBER), /only the owner/);
  await svc.publishVersion("req-skill", asked.version.seq, YOU);
  assert.equal((await svc.listSkills({}, WRITER)).skills.find((x) => x.name === "req-skill")?.pending, null);
});
