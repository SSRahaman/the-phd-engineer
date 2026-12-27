import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The skills Claude Code really used in a project's sessions: read from the transcript, remembered
  for the project, changed by a person.

  >>> WHY through `applySync`: the list is a side effect of an upload, and the two promises that
  matter are about that upload: it writes the list once, and it never fails because of the list.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-used-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-used-skills";
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_AUTH;

const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { registerDevice } = await import("../src/lib/devices");
const { applySync } = await import("../src/lib/claude/sync");
const { getSession } = await import("../src/lib/claude/sessions");
const { parseChunk } = await import("../src/lib/claude/transcript");
const { noteUsedSkills, setUsedSkill, usedSkills } = await import("../src/lib/skills/used");
const { localPrincipal } = await import("../src/lib/auth/principal");
const route = await import("../src/app/api/projects/[id]/skills/route");
const bin = await import("../src/app/api/trash/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

/** What a page of the open local dashboard sends with its own requests. */
const PAGE = { "sec-fetch-site": "same-origin" };
const DEVICE = "dev-laptop-01";
const project = await (await getStore()).createProject({ name: "Shop", slug: "shop" });
await registerDevice({ id: DEVICE, name: "Work laptop" }, localPrincipal());

const call = (name: string, input: unknown, more: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "assistant", timestamp: "2026-12-01T10:00:00Z", ...more, message: { role: "assistant", content: [{ type: "tool_use", name, input }] } }) + "\n";
const send = (sessionId: string, offset: number, chunk: string) =>
  applySync({ deviceId: DEVICE, sessionId, projectId: project.id, offset, chunk }, localPrincipal());
const names = async () => (await usedSkills(project.id)).skills.map((s) => s.name);

/** Counts (and can fail) the writes of the one document this file is about. */
async function watchWrites(fail = false) {
  const docs = await getDocStore();
  let writes = 0;
  const watched = (method: "create" | "patch") => {
    const real = docs[method].bind(docs) as (...a: unknown[]) => Promise<boolean>;
    return mock.method(docs, method, (async (...a: unknown[]) => {
      if (a[1] !== "skillsUsed") return real(...a);
      writes++;
      if (fail) throw new Error("store is down");
      return real(...a);
    }) as never);
  };
  const mocks = [watched("create"), watched("patch")];
  return { count: () => writes, stop: () => mocks.forEach((m) => m.mock.restore()) };
}

test("the transcript gives the names of the skills it loaded", () => {
  const p = parseChunk(
    call("Skill", { skill: "nextjs" }) + call("Skill", { skill: "nextjs" }) +
    call("mcp__phd__phd_get_skill", { name: "postgresql" }) +
    call("Skill", { skill: "figma:figma-use" }) + call("Skill", { skill: "../etc" }) + call("Skill", {}) +
    call("Read", { name: "react" }) + call("Skill", { skill: "react" }, { isSidechain: true }));
  assert.deepEqual(p.skills, ["nextjs", "postgresql", "react"], "a plug-in's skill and a wrong name are left out; a sub-agent's skill counts");
});

test("a skill that could not be loaded was not used", () => {
  const load = (id: string, skill: string, tool = "Skill") => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: tool, input: { skill, name: skill } }] } }) + "\n";
  const answer = (id: string, failed: boolean, more = {}) => JSON.stringify({ type: "user", ...more, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(failed ? { is_error: true } : {}), content: "…" }] } }) + "\n";
  const used = (...lines: string[]) => parseChunk(lines.join("")).skills;
  assert.deepEqual(used(load("t1", "nextj"), answer("t1", true)), [], "Unknown skill: nextj");
  assert.deepEqual(used(load("t1", "nextj"), load("t2", "nextjs"), answer("t2", false), answer("t1", true)), ["nextjs"], "two calls at once");
  assert.deepEqual(used(load("t1", "react", "mcp__phd__phd_get_skill"), answer("t1", true), load("t2", "react"), answer("t2", false)), ["react"], "the second try worked");
  assert.deepEqual(used(load("t1", "nextj"), answer("t1", true, { isSidechain: true })), [], "a sub-agent's call too");
  assert.deepEqual(used(load("t1", "nextjs")), ["nextjs"], "the answer may come with the next piece: most calls work");
  assert.deepEqual(used(answer("t1", true)), []);
});

test("two uploads of one session write the list once", async () => {
  const id = "session-used-0001";
  const w = await watchWrites();
  try {
    const one = call("Skill", { skill: "nextjs" });
    const r = await send(id, 0, one);
    assert.ok(r.ok);
    assert.ok((await send(id, r.byteCount, one)).ok);
  } finally { w.stop(); }
  assert.equal(w.count(), 1);
  assert.deepEqual(await names(), ["nextjs"]);
  assert.ok(!("skillNames" in (await getSession(id))!), "the bookkeeping is not sent to a reader");
});

test("a failing store does not fail the upload, and the next piece tries again", async () => {
  const id = "session-used-0002";
  const quiet = mock.method(console, "error", () => {});
  const w = await watchWrites(true);
  const chunk = call("Skill", { skill: "mongodb" });
  let r;
  try { r = await send(id, 0, chunk); } finally { w.stop(); quiet.mock.restore(); }
  assert.ok(r.ok && w.count() > 0);
  assert.equal((await getSession(id))?.byteCount, Buffer.byteLength(chunk));
  assert.ok(!(await names()).includes("mongodb"));
  assert.ok((await send(id, r.byteCount, chunk)).ok);
  assert.ok((await names()).includes("mongodb"));
});

test("a conversation that gets its project later brings the skills it used before (#card1655)", async () => {
  const store = await getStore(), skills = async (id: string) => (await usedSkills(id)).skills.map((s) => s.name).sort();
  const piece = (sessionId: string, offset: number, chunk: string, projectId?: string) => applySync({ deviceId: DEVICE, sessionId, projectId, offset, chunk }, localPrincipal());
  const load = (skill: string) => call("Skill", { skill });
  // The folder is linked afterwards, and nothing new was said in the conversation.
  const later = await store.createProject({ name: "Linked later", slug: "linked-later" });
  const one = await piece("session-used-0101", 0, load("react") + load("postgresql"));
  assert.ok(one.ok && one.projectId === null);
  assert.ok((await piece("session-used-0101", one.byteCount, "", later.id)).ok);
  assert.deepEqual(await skills(later.id), ["postgresql", "react"]);
  assert.ok(!Object.keys((await getSession("session-used-0101"))!).some((k) => k.startsWith("skill")), "the bookkeeping is not sent to a reader");
  // Linked, and the conversation goes on.
  const more = await store.createProject({ name: "Goes on", slug: "goes-on" });
  const two = await piece("session-used-0102", 0, load("react"));
  assert.ok(two.ok);
  const w = await watchWrites();
  try {
    const next = await piece("session-used-0102", two.byteCount, load("typescript"), more.id);
    assert.ok(next.ok);
    assert.ok((await piece("session-used-0102", next.byteCount, load("react"), more.id)).ok);
  } finally { w.stop(); }
  assert.deepEqual(await skills(more.id), ["react", "typescript"]);
  assert.equal(w.count(), 1, "one write for all of them, and none for a name that is known");
  // The same conversation under another project: that one's list names them too.
  const third = await store.createProject({ name: "Moved", slug: "moved" }), at = (await getSession("session-used-0102"))!.byteCount;
  assert.ok((await piece("session-used-0102", at, "", third.id)).ok);
  assert.deepEqual(await skills(third.id), ["react", "typescript"]);
});

test("a removed name stays removed when the skill is used again", async () => {
  await setUsedSkill(project.id, "nextjs", false);
  await noteUsedSkills(project.id, ["nextjs"], new Date().toISOString());
  assert.ok((await send("session-used-0003", 0, call("Skill", { skill: "nextjs" }))).ok);
  const now = await usedSkills(project.id);
  assert.ok(!now.skills.some((s) => s.name === "nextjs"));
  assert.deepEqual(now.removed, ["nextjs"]);
});

test("names noted at the same moment are all kept", async () => {
  const { id } = await (await getStore()).createProject({ name: "Other", slug: "other" });
  await Promise.all(["alpha", "beta", "gamma"].map((n) => noteUsedSkills(id, [n], "2026-12-01T10:00:00.000Z")));
  assert.deepEqual((await usedSkills(id)).skills.map((s) => s.name).sort(), ["alpha", "beta", "gamma"]);
  assert.equal(await noteUsedSkills("no-such-project", ["alpha"], "2026-12-01T10:00:00.000Z"), false);
  assert.deepEqual((await usedSkills("no-such-project")).skills, []);
});

test("the route answers the list and changes it", async () => {
  const at = (id: string) => ({ params: Promise.resolve({ id }) });
  const url = "http://localhost/api/projects/x/skills";
  const post = (body: unknown, id = project.id) =>
    route.POST(new Request(url, { method: "POST", headers: { ...PAGE, "content-type": "application/json" }, body: JSON.stringify(body) }), at(id));

  const back = await post({ name: "nextjs", shown: true });
  assert.equal(back.status, 200);
  assert.deepEqual((await back.json()).removed, []);
  const got = await (await route.GET(new Request(url), at(project.id))).json();
  assert.ok(got.skills.some((s: { name: string }) => s.name === "nextjs"));

  assert.equal(got.skills.find((s: { name: string }) => s.name === "nextjs").leftOut, "unpublished", "the library has no such skill, so the prompt does not name it");

  assert.equal((await route.POST(new Request(url, { method: "POST", body: "{}" }), at(project.id))).status, 401, "a stranger changes nothing");
  assert.equal((await post({ name: "Not A Name", shown: true })).status, 400);
  assert.equal((await post({ name: "nextjs" })).status, 400, "shown is required");
  assert.equal((await post({ name: "nextjs", shown: false }, "no-such-project")).status, 404);
  assert.equal((await route.GET(new Request(url), at("no-such-project"))).status, 404);
});

test("the list stays while the project is in the bin, and goes when the bin is emptied", async () => {
  const store = await getStore();
  await store.deleteProject(project.id);
  assert.ok((await names()).length > 0);
  assert.equal((await bin.DELETE(new Request("http://localhost/api/trash", { method: "DELETE", headers: PAGE }))).status, 200);
  assert.deepEqual(await usedSkills(project.id), { skills: [], removed: [] });
});

test("a skill the person added to the old stack list of part 1 stays; the lines the dashboard wrote go", async () => {
  const { getTemplate, saveTemplate } = await import("../src/lib/promptTemplate");
  const p = await (await getStore()).createProject({ name: "Old list", slug: "old-list" });
  const heading = "**Load the skills that fit this stack** (best practice of each is mandatory)\n";
  await saveTemplate(p.id, { before: `Read first.\n\n${heading}- \`nextjs\`\n- \`my-own-skill\`\n- \`react\` for the panels\n\nThen work.` });
  const { before } = await getTemplate(p.id);
  assert.match(before, /Load the skills that fit this stack[^\n]*\n- `my-own-skill`\n- `react` for the panels\n\nThen work\./);
  assert.doesNotMatch(before, /`nextjs`/);
  await saveTemplate(p.id, { before: `Read first.\n\n${heading}- \`nextjs\`\n\nThen work.` });
  assert.equal((await getTemplate(p.id)).before.replace(/\n+/g, " "), "Read first. Then work.");
});
