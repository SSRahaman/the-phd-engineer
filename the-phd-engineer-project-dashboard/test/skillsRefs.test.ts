import { SKILL_LAYOUT_TEXT, SKILL_PROTOCOL_TEXT } from "../src/lib/skills/layout";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MISSING_SKILL, listForModel, skillForModel } from "../src/lib/skills/forModel";
import { NO_PROMPT_SKILLS, PROMPT_SKILLS_MAX, SKILL_UPDATE_LINE, leftOut, promptSkillNames, skillRefsIn, skillRefText, skillsToLoad, withSkillUpdate } from "../src/lib/skills/refs";
import type { SkillDetail, SkillSummary } from "../src/lib/skills/contract";

/*
  How Claude is pointed through a skill and to a skill:
  - a reference `skill:<name>` in a prompt or a card, as the `//` picker inserts it;
  - the reading order of one skill (its index first);
  - what Claude is told when no skill fits.
*/

test("refs: skill:<name> is found as a whole token, once each, in the order first named", () => {
  assert.deepEqual(skillRefsIn("Use `skill:nextjs` and skill:react, then `skill:nextjs` again."), ["nextjs", "react"]);
  assert.deepEqual(skillRefsIn("(skill:a-b) [skill:c]\nskill:d."), ["a-b", "c", "d"]);
  // Not a reference: glued to a word, part of an address, a name the library would refuse.
  assert.deepEqual(skillRefsIn("myskill:x https://h/skill:y a.skill:z skill: spaced skill:Upper skill:-x skill:bad- skill:" ), []);
  // A name runs to its end; a longer one is not cut down to a valid one.
  assert.deepEqual(skillRefsIn(`skill:${"a".repeat(64)}`), ["a".repeat(64)]);
  assert.deepEqual(skillRefsIn(`skill:${"a".repeat(65)}`), []);
  assert.equal(skillRefsIn(Array.from({ length: 40 }, (_, i) => `skill:s${i}`).join(" ")).length, 20, "at most twenty");
});

test("refs: inserted as inline code in markdown, bare inside code; and found again either way", () => {
  assert.equal(skillRefText("nextjs"), "`skill:nextjs`");
  assert.equal(skillRefText("nextjs", true), "skill:nextjs");
  assert.deepEqual(skillRefsIn(`a ${skillRefText("x")} b ${skillRefText("y", true)}`), ["x", "y"]);
  // A card's body reaches part 2 with its HTML stripped: the reference survives that.
  assert.deepEqual(skillRefsIn("<p>Use <code>skill:nextjs</code></p>".replace(/<[^>]+>/g, " ")), ["nextjs"]);
});

test("the load block is one list: named, used and fitting the stack, once each, by name", () => {
  const known = { used: ["tailwind", "nextjs"], removed: [], stack: ["react", "nextjs"], published: ["nextjs", "react", "tailwind", "aws", "the-phd-engineer"] };
  const block = skillsToLoad("`skill:nextjs`, `skill:aws` and `skill:the-phd-engineer`", known);
  assert.match(block, /^## Load these skills before you start\n\n- `aws`\n- `nextjs`\n- `react`\n- `tailwind`\n\n/, "sorted, and without the working method itself");
  assert.match(block, /with the Skill tool\. Otherwise call `phd_get_skill`/);
  assert.match(block, /index\.md first/);
  assert.equal(skillsToLoad("skill:aws skill:nextjs", { ...known, used: [...known.used].reverse() }), block, "the order of use changes nothing");
});

test("the load block holds published skills only, and is empty when there is none", () => {
  assert.equal(skillsToLoad("nothing here", NO_PROMPT_SKILLS), "");
  assert.equal(skillsToLoad("skill:waiting", { used: ["gone"], removed: [], stack: ["react"], published: ["aws"] }), "");
  assert.equal(withSkillUpdate("Part 3", ""), "Part 3", "nothing to update, no sentence");
  const done = withSkillUpdate("Part 3", "a list");
  assert.equal(done, `Part 3\n\n${SKILL_UPDATE_LINE}`);
  assert.equal(withSkillUpdate(done, "a list"), done, "a part 3 that was saved with the sentence does not get it twice");
});

test("a removed skill is not brought back by the stack, only by a person who names it", () => {
  const known = { used: [], removed: ["react"], stack: ["react"], published: ["react"] };
  assert.deepEqual(promptSkillNames("", known), []);
  assert.deepEqual(promptSkillNames("Use skill:react", known), ["react"]);
});

test("with too many skills, the named ones stay, then the used ones", () => {
  const used = Array.from({ length: 12 }, (_, i) => `b${String(i).padStart(2, "0")}`);
  const names = promptSkillNames("skill:z-named", { used, removed: [], stack: ["a-stack"], published: ["z-named", "a-stack", ...used] });
  assert.equal(names.length, PROMPT_SKILLS_MAX);
  assert.ok(names.includes("z-named") && !names.includes("a-stack"), names.join());
});

test("a skill the prompt does not name has a reason, and one it names has none", () => {
  const used = Array.from({ length: 9 }, (_, i) => `b${i}`), known = { used: [...used, "mine", "the-phd-engineer"], removed: [], stack: [], published: [...used, "the-phd-engineer"] };
  const why = (name: string, text = "") => leftOut(name, promptSkillNames(text, known), known.published);
  assert.deepEqual(used.map((n) => why(n)), [...Array(PROMPT_SKILLS_MAX).fill(null), "full"]);
  assert.equal(why("mine"), "unpublished");
  assert.equal(why("the-phd-engineer"), "method");
  assert.deepEqual([why("b8", "Use skill:b8"), why("b7", "Use skill:b8")], [null, "full"], "naming one in the text takes a place");
});

const summary = (name: string): SkillSummary => ({
  name, title: name, description: `Use when ${name}.`, tags: [], published: { seq: 1, digest: "d", label: "v1", at: "", by: "" }, pending: null,
  files: 1, bytes: 1, versions: 1, autoInstall: false, devices: { installed: 0, behind: 0 }, createdAt: "", updatedAt: "", updatedBy: "",
});
const detail = (paths: string[]): SkillDetail => ({
  skill: summary("nextjs"), versions: [], shown: { seq: 1, digest: "d", label: "v1" },
  files: paths.map((path) => ({ path, size: 100, sha256: "0".repeat(64) })), skillMd: "---\nname: nextjs\ndescription: d\n---\n# Next.js\n", installs: [], canPublish: false,
} as unknown as SkillDetail);

test("reading order: a skill with an index sends Claude to it, by the exact call, before the file list", () => {
  const shown = skillForModel(detail(["SKILL.md", "index.md", "topics/routing.md", "learn/01-start-here.md"]));
  const at = shown.indexOf('Index: phd_read_skill_file { name: "nextjs", path: "index.md" }');
  assert.ok(at > 0, shown.slice(0, 400));
  assert.ok(at < shown.indexOf("Files in the library"));
  assert.match(shown, /read the index first, then only the topic files the task needs; never the whole skill/);
  // The owner's spelling, Index.md, is the index too; the exact path is named.
  assert.match(skillForModel(detail(["SKILL.md", "Index.md"])), /path: "Index\.md"/);
});

test("reading order: a large skill without an index says to search first; a small one says nothing extra", () => {
  const big = skillForModel(detail(["SKILL.md", ...Array.from({ length: 12 }, (_, i) => `ref/${i}.md`)]));
  assert.match(big, /large and has no index\.md: find the file you need with phd_search_skill/);
  const small = skillForModel(detail(["SKILL.md", "ref/a.md"]));
  assert.doesNotMatch(small, /Index:|no index\.md/);
  assert.match(small, /When to use: Use when nextjs\.\n\nFiles in the library/, "no empty line added");
});

test("no skill fits: Claude offers to write one, researches at official sources, checks it against the standard, sends it — and the owner publishes", () => {
  const empty = listForModel({ skills: [], totals: { skills: 0, bytes: 0, pending: 0, deleted: 0 }, limits: { skillBytes: 0, quotaBytes: 0, fileBytes: 0, filesPerSkill: 0 }, canPublish: false, directUpload: false });
  assert.equal(empty.next, MISSING_SKILL);
  assert.match(MISSING_SKILL, /tell the person which skill is missing and offer to write it/);
  assert.match(MISSING_SKILL, /official sources/);
  assert.match(MISSING_SKILL, /check it against the standard that follows, and send it with phd_save_skill, which also keeps it on this computer, or with phd_publish_skill where that tool is not offered\. It is an update request: it waits until the owner publishes it\./);
  // The standard it is told to check against is really there, after the layout: every numbered line of it.
  assert.ok(MISSING_SKILL.indexOf(SKILL_PROTOCOL_TEXT) > MISSING_SKILL.indexOf(SKILL_LAYOUT_TEXT), "the layout, then the standard");
  for (const part of ["index.md", "topics/", "learn/"]) assert.ok(MISSING_SKILL.includes(part), part);
  const some = listForModel({ ...{ skills: [summary("react")] }, totals: { skills: 1, bytes: 0, pending: 0, deleted: 0 }, limits: { skillBytes: 0, quotaBytes: 0, fileBytes: 0, filesPerSkill: 0 }, canPublish: false, directUpload: false });
  assert.doesNotMatch(some.next, /offer to write/);
});
