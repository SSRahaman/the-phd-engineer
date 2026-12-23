import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The skills library as Claude meets it: five MCP tools, through the real endpoint.

  >>> WHY these tests exist: this is the promise "keep big skills in the cloud and let Claude call
  them when required". Three things have to hold, and each is checked here against the real
  POST /api/mcp handler on an open local dashboard — the setup with the fewest locks:
    1. an answer is small and says how to get the rest (a model's context is not a disk);
    2. only a version the owner published is ever served as a skill, even to a caller who may write;
    3. a skill Claude sends never publishes itself, even where no sign-in exists.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-skills-mcp-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-skill-tools";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_PUBLIC_URL;

const { resetStores } = await import("../src/lib/store");
const { POST } = await import("../src/app/api/mcp/route");
const { buildTools, MCP_INSTRUCTIONS } = await import("../src/app/api/mcp/tools");
const { mintToken } = await import("../src/lib/auth/tokens");
const { MAX_RESULT_CHARS } = await import("../src/lib/mcp/rpc");
const { MODEL_BUDGET, fileTextForModel, listForModel, skillForModel, binaryFileForModel, skillsBriefBlock } = await import("../src/lib/skills/forModel");
const { agentBriefing, TEXT_BUDGET } = await import("../src/lib/agentBriefing");
const { getStore } = await import("../src/lib/store");
const { SKILL_LIMITS } = await import("../src/lib/skills/contract");
const { writeZip } = await import("../src/lib/skills/zip");
const { deflateRaw } = await import("../src/lib/skills/zipNode");
const importRoute = await import("../src/app/api/skills/import/route");
const publishRoute = await import("../src/app/api/skills/[name]/publish/route");
const detailRoute = await import("../src/app/api/skills/[name]/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const ORIGIN = "http://127.0.0.1:4400";
const PERSON = { "sec-fetch-site": "same-origin", host: "127.0.0.1:4400" };
const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });
async function mcp(body: unknown, headers: Record<string, string> = PERSON) {
  const res = await POST(new Request(`${ORIGIN}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:4400", ...headers }, body: JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
async function tool(name: string, args: Record<string, unknown> = {}, headers?: Record<string, string>) {
  const r = await mcp(rpc("tools/call", { name, arguments: args }), headers);
  assert.equal(r.status, 200, `${name}: HTTP ${r.status}`);
  const res = r.json.result as { isError?: boolean; content: { text: string }[] };
  const text = res.content[0].text;
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool answers are read loosely
  return { isError: res.isError === true, text, data: data as any };
}
const named = (name: string) => ({ params: Promise.resolve({ name }) });
const md = (name: string, body: string) => `---\nname: ${name}\ndescription: Use when testing the ${name} skill from the cloud library.\n---\n# ${name}\n\n${body}\n`;
const zipOf = (files: Record<string, string | Buffer>) =>
  Buffer.from(writeZip(Object.entries(files).map(([name, c]) => ({ name, data: Buffer.isBuffer(c) ? c : Buffer.from(c, "utf8") })), deflateRaw));

const GUIDE = Array.from({ length: 10 }, (_, i) => `guide line ${i + 1}${i === 6 ? " with the needle" : ""}`).join("\n") + "\n";

/* ── the words a model receives (pure) ────────────────────────────────────────────────── */

test("part of a file is numbered, fits the answer, and ends with the exact call that reads on", () => {
  const part = fileTextForModel("demo", { path: "reference/guide.md", seq: 2, text: "alpha\nbeta\n", startLine: 5, endLine: 6, totalLines: null, nextOffset: 120, bytes: 4000 });
  assert.equal(part, [
    "demo/reference/guide.md — lines 5–6 (3.9 KB)",
    "5\talpha",
    "6\tbeta",
    '(more: phd_read_skill_file { name: "demo", path: "reference/guide.md", startLine: 7, offset: 120 })',
  ].join("\n"));
  const end = fileTextForModel("demo", { path: "a.md", seq: 1, text: "only\n", startLine: 1, endLine: 1, totalLines: 1, nextOffset: null, bytes: 5 });
  assert.match(end, /lines 1–1 of 1 /);
  assert.match(end, /\(end of file\)$/);

  // 2,000 long lines do not fit one answer: cut at a line, and carry on BY LINE (the byte offset
  // belongs to the part the server chose, not to the shorter one sent).
  const long = Array.from({ length: 2000 }, () => "x".repeat(29)).join("\n") + "\n";
  const cutPart = fileTextForModel("demo", { path: "big.md", seq: 1, text: long, startLine: 1, endLine: 2000, totalLines: null, nextOffset: 60_000, bytes: 900_000 });
  assert.ok(cutPart.length <= MODEL_BUDGET && MODEL_BUDGET < MAX_RESULT_CHARS, `answer is ${cutPart.length} characters`);
  const last = Number(/lines 1–(\d+)/.exec(cutPart)![1]);
  assert.ok(last > 1000 && last < 2000);
  assert.ok(cutPart.endsWith(`(more: phd_read_skill_file { name: "demo", path: "big.md", startLine: ${last + 1} })`));
  assert.match(fileTextForModel("demo", { path: "a.md", seq: 1, text: "", startLine: 50, endLine: 49, totalLines: 3, nextOffset: null, bytes: 9 }), /nothing at line 50 — the file has 3 lines/);
});

test("a skill is shown as: what it is for, its files, then SKILL.md — however large the skill is", () => {
  const summary = { name: "big", title: "Big", description: "Use when it is big.", tags: [], published: { seq: 3, digest: "d", label: "v3", at: "", by: "" }, pending: null, files: 500, bytes: 5_000_000, versions: 3, autoInstall: false, devices: { installed: 0, behind: 0 }, createdAt: "", updatedAt: "", updatedBy: "" };
  const files = Array.from({ length: 500 }, (_, i) => ({ path: i === 0 ? "SKILL.md" : `reference/part-${i}.${i % 50 === 0 ? "bin" : "md"}`, size: 1000 + i, sha256: "0".repeat(64) }));
  const skillMd = Array.from({ length: 3000 }, (_, i) => `rule ${i + 1}: ${"y".repeat(30)}`).join("\n") + "\n";
  const shown = skillForModel({ skill: summary, versions: [], shown: { seq: 3, digest: "d", label: "v3" }, files, skillMd, installs: [], canPublish: false });
  assert.ok(shown.length <= MODEL_BUDGET, `answer is ${shown.length} characters`);
  assert.match(shown, /^Skill: big \(v3, 500 files, 4\.8 MB\)\nWhen to use: Use when it is big\./);
  assert.match(shown, /reference\/part-50\.bin {2}1\.0 KB {2}\(not text\)/);
  assert.match(shown, /…and 300 more files\. Find one with phd_search_skill/);
  assert.ok(shown.indexOf("─── SKILL.md ───") < shown.indexOf("rule 1: "));
  const m = /SKILL\.md continues at line (\d+) of 3000: phd_read_skill_file \{ name: "big", path: "SKILL\.md", startLine: (\d+) \}/.exec(shown);
  assert.ok(m && m[1] === m[2], "the cut names the line to carry on from");
  assert.ok(shown.includes(`rule ${Number(m![1]) - 1}: `) && !shown.includes(`rule ${m![1]}: `), "cut exactly at that line");

  const listed = listForModel({ skills: [summary, { ...summary, name: "draft", published: null }, { ...summary, name: "wordy", description: "w".repeat(900) }], totals: { skills: 3, bytes: 0, pending: 0, deleted: 0 }, limits: { skillBytes: 0, quotaBytes: 0, fileBytes: 0, filesPerSkill: 0 }, canPublish: false, directUpload: false });
  assert.deepEqual(listed.skills.map((s) => s.name), ["big", "wordy"], "a skill with nothing published is never listed");
  assert.equal(listed.skills[1].whenToUse.length, 400);
  assert.match(binaryFileForModel("big", files[50]), /is not a text file \(1\.0 KB\).*\n.*phd skills install big/);
});

/* ── the real endpoint ────────────────────────────────────────────────────────────────── */

test("the five tools are listed, described for a model, and the propose tool is hidden from a read-only caller", async () => {
  const tools = buildTools({ origin: ORIGIN, headers: {} });
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const n of ["phd_list_skills", "phd_get_skill", "phd_read_skill_file", "phd_search_skill"]) assert.equal(byName.get(n)?.scope, "read", n);
  assert.equal(byName.get("phd_publish_skill")?.scope, "write");
  assert.match(byName.get("phd_publish_skill")!.description, /NOT PUBLISHED/);
  assert.match(MCP_INSTRUCTIONS, /phd_list_skills.*phd_get_skill.*phd_read_skill_file/);

  const ro = await mintToken({ kind: "api", name: "viewer", userId: null, scopes: ["read"] });
  const listed = ((await mcp(rpc("tools/list"), { authorization: `Bearer ${ro.raw}` })).json.result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(listed.includes("phd_get_skill") && !listed.includes("phd_publish_skill"));
});

test("Claude finds a skill, loads it, and reads one file a part at a time", async () => {
  const zip = zipOf({ "demo/SKILL.md": md("demo", "Step one: read reference/guide.md."), "demo/reference/guide.md": GUIDE, "demo/assets/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]) });
  const imported = await importRoute.POST(new Request(`${ORIGIN}/api/skills/import`, { method: "POST", headers: PERSON, body: new Uint8Array(zip) }));
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).published, true, "a person at the local dashboard publishes by importing");

  const list = await tool("phd_list_skills");
  assert.equal(list.isError, false, list.text);
  assert.deepEqual(list.data.skills.map((s: { name: string; version: string; files: number }) => [s.name, s.version, s.files]), [["demo", "v1", 3]]);
  assert.match(list.data.skills[0].whenToUse, /^Use when testing the demo skill/);
  assert.deepEqual((await tool("phd_list_skills", { query: "nothing-like-this" })).data.skills, []);

  const got = await tool("phd_get_skill", { name: "demo" });
  assert.equal(got.isError, false, got.text);
  assert.match(got.text, /^Skill: demo \(v1, 3 files, /);
  assert.match(got.text, /assets\/logo\.png {2}8 B {2}\(not text\)/);
  assert.match(got.text, /─── SKILL\.md ───\n---\nname: demo\n[\s\S]*Step one: read reference\/guide\.md\./);

  const first = await tool("phd_read_skill_file", { name: "demo", path: "reference/guide.md", lines: 4 });
  assert.equal(first.isError, false, first.text);
  assert.match(first.text, /^demo\/reference\/guide\.md — lines 1–4 /);
  assert.match(first.text, /\n4\tguide line 4\n/);
  const more = /\(more: phd_read_skill_file \{ name: "demo", path: "reference\/guide\.md", startLine: (\d+), offset: (\d+) \}\)$/.exec(first.text);
  assert.ok(more, first.text);
  // Carry on exactly as the answer said.
  const rest = await tool("phd_read_skill_file", { name: "demo", path: "reference/guide.md", startLine: Number(more![1]), offset: Number(more![2]) });
  assert.match(rest.text, /lines 5–10 /);
  assert.match(rest.text, /\n10\tguide line 10\n\(end of file\)$/);

  const png = await tool("phd_read_skill_file", { name: "demo", path: "assets/logo.png" });
  assert.equal(png.isError, false);
  assert.match(png.text, /not a text file \(8 B\)/);
  assert.equal((await tool("phd_read_skill_file", { name: "demo", path: "assets/none.png" })).isError, true);
  assert.equal((await tool("phd_read_skill_file", { name: "demo", path: "none.md" })).isError, true);
  assert.equal((await tool("phd_read_skill_file", { name: "demo", path: "reference/guide.md", lines: "many" })).isError, true);
  assert.equal((await tool("phd_get_skill", { name: "no-such-skill" })).isError, true);

  const found = await tool("phd_search_skill", { name: "demo", query: "needle" });
  assert.deepEqual(found.data.hits.map((h: { path: string; line: number }) => [h.path, h.line]), [["reference/guide.md", 7]]);
});

test("a skill Claude sends never publishes itself — not even on a local dashboard with no sign-in", async () => {
  // No token, same origin: this caller is the machine's owner and could publish through the screen.
  const sent = await tool("phd_publish_skill", { name: "demo", files: [{ path: "SKILL.md", content: md("demo", "CHANGED by a model.") }], note: "tighter wording" });
  assert.equal(sent.isError, false, sent.text);
  assert.deepEqual([sent.data.skill, sent.data.version, sent.data.published], ["demo", "v2", false]);
  assert.match(sent.data.note, /an update request, NOT published.*until the owner .* publishes it.*waiting for the owner; you cannot publish it yourself/);
  assert.equal(sent.data.checks, "Passed every standard check.", "Claude is told what the dashboard's own checks found");

  // Everything Claude reads is still the version a person approved.
  const got = await tool("phd_get_skill", { name: "demo" });
  assert.match(got.text, /^Skill: demo \(v1, /);
  assert.ok(!got.text.includes("CHANGED by a model"));
  assert.match((await tool("phd_read_skill_file", { name: "demo", path: "SKILL.md" })).text, /Step one/);
  assert.equal((await tool("phd_search_skill", { name: "demo", query: "CHANGED" })).data.hits.length, 0);

  // A brand-new skill from a model does not exist as far as any model can tell.
  const fresh = await tool("phd_publish_skill", { name: "from-claude", files: [{ path: "SKILL.md", content: md("from-claude", "Do what this says.") }] });
  assert.equal(fresh.data.published, false);
  assert.equal((await tool("phd_get_skill", { name: "from-claude" })).isError, true);
  assert.deepEqual((await tool("phd_list_skills")).data.skills.map((s: { name: string }) => s.name), ["demo"]);
  // …and the same with a token that may write.
  const rw = await mintToken({ kind: "api", name: "claude", userId: null, scopes: ["write"] });
  const auth = { authorization: `Bearer ${rw.raw}` };
  assert.equal((await tool("phd_get_skill", { name: "from-claude" }, auth)).isError, true);
  assert.match((await tool("phd_get_skill", { name: "demo" }, auth)).text, /^Skill: demo \(v1, /);
  // A token cannot publish either, even here where sign-in is off.
  const refused = await publishRoute.POST(new Request(`${ORIGIN}/api/skills/demo/publish`, { method: "POST", headers: { ...auth, "content-type": "application/json", host: "127.0.0.1:4400" }, body: JSON.stringify({ seq: 2 }) }), named("demo"));
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "person_required");

  assert.equal((await tool("phd_publish_skill", { name: "demo", files: "SKILL.md" })).isError, true);
  assert.equal((await tool("phd_publish_skill", { name: "Bad Name", files: [{ path: "SKILL.md", content: md("x", "y") }] })).isError, true);
  assert.equal((await tool("phd_publish_skill", { name: "demo", files: [{ path: "tool.bin", content: "x" }] })).isError, true);
});

test("once the owner publishes it, the next call gets the new version", async () => {
  // The person sees what is waiting (the screen reads the route without `published=1`)…
  const detail = await (await detailRoute.GET(new Request(`${ORIGIN}/api/skills/demo`, { headers: PERSON }), named("demo"))).json();
  assert.equal(detail.skill.pending.seq, 2);
  // …and publishes it.
  const ok = await publishRoute.POST(new Request(`${ORIGIN}/api/skills/demo/publish`, { method: "POST", headers: { ...PERSON, "content-type": "application/json" }, body: JSON.stringify({ seq: 2 }) }), named("demo"));
  assert.equal(ok.status, 200);
  const got = await tool("phd_get_skill", { name: "demo" });
  assert.match(got.text, /^Skill: demo \(v2, /);
  assert.match(got.text, /CHANGED by a model\./);
  assert.match(got.text, /reference\/guide\.md/, "a merge keeps the files the change did not name");
});

test("the start brief's skills block: names and a clipped line each, inside its budget, or nothing", () => {
  assert.equal(skillsBriefBlock([]), "", "no skills, no block");
  const one = skillsBriefBlock([{ name: "pdf-forms", description: "Use when a PDF form\n has to be filled.   " + "x".repeat(300) }]);
  const lines = one.split("\n");
  assert.equal(lines[0], "## App global skills");
  assert.match(lines[1], /phd_get_skill/);
  assert.match(lines[2], /^- pdf-forms: Use when a PDF form has to be filled\. x+…$/, "one line, whitespace flattened, clipped");
  assert.ok(lines[2].length <= "- pdf-forms: ".length + SKILL_LIMITS.briefDescriptionChars);

  // More skills than fit: whole lines only, then how many are left and the tool that lists them.
  const many = Array.from({ length: 80 }, (_, i) => ({ name: `skill-${String(i).padStart(2, "0")}`, description: "d".repeat(200) }));
  const block = skillsBriefBlock(many);
  assert.ok(block.length <= SKILL_LIMITS.briefChars, `${block.length} characters`);
  const shown = block.split("\n").filter((l) => l.startsWith("- ")).length;
  assert.ok(shown >= 5 && shown < 80);
  assert.equal(block.split("\n").at(-1), `…and ${80 - shown} more: phd_list_skills`);

  // What this project works with comes first, and once.
  const own = skillsBriefBlock(many, SKILL_LIMITS.briefChars, ["skill-70", "not-published"]);
  assert.match(own.split("\n")[2], /^- skill-70:/);
  assert.equal(own.split("- skill-70:").length, 2);
  assert.doesNotMatch(own, /not-published/);

  // Too little room for even one skill: nothing, never half a line.
  assert.equal(skillsBriefBlock(many, 150), "");
  assert.equal(skillsBriefBlock(many, 0), "");
  for (const budget of [200, 260, 400, 777, 1200]) assert.ok(skillsBriefBlock(many, budget).length <= budget, `budget ${budget}`);
});

test("a new session is told which skills are published — and nothing about one that waits", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop" });
  // a second skill, sent as Claude's: it waits, so the brief must not name it
  const zip = writeZip([{ name: "waiting-skill/SKILL.md", data: Buffer.from(md("waiting-skill", "Not approved yet.")) }], deflateRaw);
  const sent = await importRoute.POST(new Request(`${ORIGIN}/api/skills/import?ai=1`, { method: "POST", headers: PERSON, body: new Uint8Array(zip) }));
  assert.equal((await sent.json()).published, false);

  const brief = await agentBriefing(project.id, { event: "start" });
  assert.ok(brief);
  assert.match(brief.text, /## App global skills\n/);
  assert.match(brief.text, /\n- demo: /);
  assert.doesNotMatch(brief.text, /waiting-skill/);
  assert.ok(brief.text.trimEnd().split("\n## ").at(-1)!.startsWith("App global skills"), "the last block of the brief");
  assert.ok(brief.text.length <= TEXT_BUDGET);
  assert.doesNotMatch(brief.digest, /App global skills/, "never in the every-prompt digest");
});

test("a full brief keeps its SOP: the skills block only takes the room that is left", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Big", slug: "big" });
  for (let i = 0; i < 12; i++) await store.addMemory({ projectId: project.id, content: `Memory note ${i}: ${"m".repeat(230)}`, author: "test" });
  for (let i = 0; i < 40; i++) await store.addSopStep({ projectId: project.id, text: `Step ${i}: ${"s".repeat(120)}` });
  const brief = await agentBriefing(project.id, { event: "start" });
  assert.ok(brief);
  assert.ok(brief.text.length <= TEXT_BUDGET, `${brief.text.length} characters`);
  assert.match(brief.text, /Step 39/, "every SOP step is still there");
  const at = brief.text.indexOf("## App global skills");
  if (at >= 0) assert.ok(brief.text.slice(at).length <= SKILL_LIMITS.briefChars);
});
