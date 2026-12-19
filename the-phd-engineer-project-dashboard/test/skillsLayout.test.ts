import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSkillMd, lacksIndex } from "../src/lib/skills/content";
import { checkManifestFiles, checkSkillPath, wrapperFolder } from "../src/lib/skills/contract";
import { listZip, readZipEntry, writeZip } from "../src/lib/skills/zip";
import { inflateRaw } from "../src/lib/skills/zipNode";
import { SKILL_LAYOUT_TEXT, SKILL_PROTOCOL, SKILL_PROTOCOL_TEXT, skillTemplate, TEMPLATE_NAME } from "../src/lib/skills/layout";
import { standardChecks } from "../src/lib/skills/contract";

/*
  The recommended skill layout (SKILL.md, index.md, topics/, learn/) and the template a person or
  Claude starts a skill from. What is proven here: the template is a skill the library accepts
  once its placeholders are filled, and refuses while they are not.
*/

const enc = (s: string) => new TextEncoder().encode(s);
const fill = (s: string) => s.replace(/<[^<>]*>/g, "x");

test("template: the owner's layout — SKILL.md, index.md, topics/ and learn/ — every path one the library takes", () => {
  const files = skillTemplate();
  assert.deepEqual(files.map((f) => f.path), [
    "SKILL.md", "index.md", "topics/topic-one.md", "topics/topic-two.md", "learn/01-start-here.md", "learn/02-next-part.md",
  ]);
  for (const f of files) assert.equal(checkSkillPath(f.path).ok, true, f.path);
  const listed = checkManifestFiles(files.map((f) => ({ path: f.path, size: enc(f.content).length, sha256: "a".repeat(64) })));
  assert.equal(listed.ok, true);
  assert.equal(lacksIndex(files.map((f) => ({ path: f.path, size: f.content.length }))), false, "the template carries its own index");
});

test("template: unchanged, SKILL.md is refused with a reason; with the placeholders filled, it is accepted", () => {
  const md = skillTemplate()[0].content;
  const as = checkSkillMd(TEMPLATE_NAME, enc(md));
  assert.equal(as.ok, false, "a template uploaded as it is must not become a skill that says nothing");
  assert.match(as.ok ? "" : as.reasons.join(" "), /tags/);
  const filled = checkSkillMd(TEMPLATE_NAME, enc(fill(md)));
  assert.equal(filled.ok, true);
  assert.equal(filled.ok && filled.flags.length, 0, "the template itself raises no review flag");
});

test("template: a name and a subject are written in; a name the library would refuse falls back to the template's", () => {
  const files = skillTemplate({ name: "nextjs", subject: "Next.js" });
  const md = files[0].content;
  assert.match(md, /^---\nname: nextjs\ndescription: .*Next\.js.*\n---\n# Next\.js\n/);
  assert.equal(checkSkillMd("nextjs", enc(fill(md))).ok, true);
  assert.match(files[1].content, /^# Next\.js — index\n/);
  for (const bad of ["Next.js", "the-phd-engineer", "uploads", "a--b", ""]) {
    assert.match(skillTemplate({ name: bad }).at(0)!.content, new RegExp(`^---\\nname: ${TEMPLATE_NAME}\\n`), JSON.stringify(bad));
  }
  // A subject is one line: it cannot add a front matter key or a heading of its own.
  const odd = skillTemplate({ subject: "A\nname: evil\n# B" })[0].content;
  assert.equal(odd.split("\n").filter((l) => l.startsWith("name:")).length, 1);
});

test("template: index.md names every topic and every part of the guide, and each part says what it needs first", () => {
  const files = skillTemplate();
  const index = files.find((f) => f.path === "index.md")!.content;
  for (const f of files.filter((x) => x.path.startsWith("topics/") || x.path.startsWith("learn/"))) {
    assert.ok(index.includes(`| ${f.path} |`), `index.md lists ${f.path}`);
  }
  assert.match(index, /## Sources\n[\s\S]*\| Checked \|/, "sources carry the date they were checked");
  for (const f of files.filter((x) => x.path.startsWith("learn/"))) assert.match(f.content, /Needs first: /, f.path);
  assert.match(files[0].content, /Read `index\.md`[\s\S]*Open only the topic files/, "SKILL.md sends Claude to the index first");
});

test("the layout as Claude is told it names the four parts", () => {
  for (const part of ["SKILL.md", "index.md", "topics/", "learn/"]) assert.ok(SKILL_LAYOUT_TEXT.includes(part), part);
  assert.ok(SKILL_LAYOUT_TEXT.length < 1_000, "short enough to repeat in a tool's answer");
});

test("the template download: the .zip the browser builds is one the library's own reader opens, as the folder my-skill/", () => {
  // The same call SkillTemplate.tsx makes (no deflate: the browser has none to give the writer).
  const files = skillTemplate();
  const zip = writeZip(files.map((f) => ({ name: `${TEMPLATE_NAME}/${f.path}`, data: enc(f.content) })));
  const entries = listZip(zip, { maxEntries: 100 });
  const names = entries.map((e) => e.name);
  assert.equal(wrapperFolder(names), TEMPLATE_NAME, "one top folder, dropped on import");
  const md = entries.find((e) => e.name === `${TEMPLATE_NAME}/SKILL.md`)!;
  assert.equal(new TextDecoder().decode(readZipEntry(zip, md, inflateRaw)), files[0].content);
});

/*
  "Before update skills claude should always check is that standard protocol or not" (the owner,
  19 Dec 2026). What Claude is told to check and what the dashboard checks must be the same list:
  a rule only one side knows is either never checked, or checked and never explained.
*/
test("the protocol Claude is given names exactly the checks the dashboard runs, each once", () => {
  const checked = standardChecks({ flags: [] }, false).map((c) => c.id).sort();
  assert.deepEqual(SKILL_PROTOCOL.map((p) => p.check).sort(), checked);
  assert.equal(new Set(SKILL_PROTOCOL.map((p) => p.check)).size, SKILL_PROTOCOL.length);
  for (const p of SKILL_PROTOCOL) assert.ok(p.text.length > 30 && p.text.endsWith("."), p.check);
  // Numbered, and it says what to do when a rule cannot be met.
  for (let i = 1; i <= SKILL_PROTOCOL.length; i++) assert.ok(SKILL_PROTOCOL_TEXT.includes(`\n${i}. `), `line ${i}`);
  assert.match(SKILL_PROTOCOL_TEXT, /^Before you send, check the skill against the standard/);
  assert.match(SKILL_PROTOCOL_TEXT, /say which and why in the note\.$/);
});

test("the template passes the protocol's own link rule: every file its SKILL.md and index.md name is in it", async () => {
  const { missingLinks } = await import("../src/lib/skills/content");
  const files = skillTemplate({ name: "nextjs", subject: "Next.js" });
  const guides = files.filter((f) => f.path === "SKILL.md" || f.path === "index.md").map((f) => ({ path: f.path, text: f.content }));
  assert.deepEqual(missingLinks(guides, files), [], "a skill started from the template must not arrive with 'Links to missing files'");
});
