import { checkSkillName } from "./contract";

/**
 * The RECOMMENDED shape of a skill in the App global skills, and a template to start one from.
 *
 * The owner's words (19 Dec 2026), with Next.js as the example: a skill holds an index of every
 * topic "so [Claude does] not need to read [it] full", a folder of topics, and a topic-by-topic
 * guide "a non developer [can] learn from beginning to pro with prerequisites".
 *
 *     nextjs/
 *       SKILL.md                     front matter (name, description) + how to read the skill
 *       index.md                     every topic in one table: topic, file, one line; the learning
 *                                    path; the sources with the date each was checked
 *       topics/<topic>.md            one topic per file, read only when a task needs it
 *       learn/01-start-here.md       a guide for a person new to the subject, in order, from the
 *       learn/02-….md                first step to expert; each part names what it needs first
 *
 * >>> WHY this shape: Claude meets a skill through its description, then SKILL.md, then the files
 * SKILL.md sends it to (design §5.2). In a large skill SKILL.md cannot name every file, so Claude
 * searches. One table that names every topic with its file lets it read the table and then ONE
 * file — the cost of a large skill stays the cost of the part a task needs. The guide for people
 * is kept apart (`learn/`) because it is written for someone else: it explains words Claude knows
 * and walks in an order Claude does not need.
 *
 * >>> RULE: this is a RECOMMENDATION. Nothing refuses a skill of another shape; a large skill
 * without an index is only noted (`lacksIndex` in content.ts, flag `noindex`).
 * >>> RESTRICTION: no `node:` import and nothing that touches the store — the browser builds the
 * template download from this file, and the MCP prompt `write_skill` reads it on the server.
 */

/** The name the downloadable template carries. A person renames the folder and `name:` together. */
export const TEMPLATE_NAME = "my-skill";

/** The layout in a few lines, as Claude is told it wherever it may write or fix a skill. */
export const SKILL_LAYOUT_TEXT = [
  "Recommended layout of a skill (the owner's, with Next.js as the example):",
  "- SKILL.md — front matter (name, description: what it is for and when to use it), then how to read the skill: \"read index.md first, then only the topic files the task needs\".",
  "- index.md — every topic in one table (topic | file | one line on what it answers), the learning path, and the official sources with the date each was checked.",
  "- topics/<topic>.md — one topic per file: when it applies, how to do it, mistakes to avoid, its sources.",
  "- learn/NN-<part>.md — a guide for a person who is not a developer, in order from the first step to expert; each part says its level and what it needs first (its prerequisites).",
].join("\n");

/**
 * What Claude checks BEFORE it sends a skill or a change to one — "before update skills claude
 * should always check is that standard protocol or not" (the owner, 19 Dec 2026).
 *
 * >>> WHY Claude is told and the server checks too: the server applies the same rules when the
 * version arrives and shows the owner the result (`standardChecks`). Telling Claude first means a
 * request reaches the owner already clean, instead of the owner sending it back. Each line here
 * names a rule the server really applies; a line without one would be a rule nobody checks.
 * >>> RULE: keep this in step with `standardChecks` (contract.ts) — test/skillsLayout.test.ts
 * holds every check id to a line here.
 */
export const SKILL_PROTOCOL: readonly { check: string; text: string }[] = [
  { check: "skill-md", text: "SKILL.md starts with front matter holding `name:` (exactly the skill's name) and `description:` (what it is for and when to use it, plain text with no <tags>). A version without them is refused." },
  { check: "noindex", text: "A skill with more than a few files has an index.md that lists EVERY topic file: topic | file | one line." },
  { check: "links", text: "Every file SKILL.md and index.md link to is in the skill. Check each path you wrote against the files you send." },
  { check: "secret", text: "No file holds a key, token or password, not even as an example: write a placeholder like <your-api-key>." },
  { check: "tools", text: "Do not add `allowed-tools:` to SKILL.md unless the person asked for it: it lets Claude use those tools without asking." },
  { check: "hooks", text: "Do not add `hooks:` to SKILL.md unless the person asked for it: they run by themselves." },
  { check: "commands", text: "Do not put a command that runs when the skill is loaded (a line starting with ! in backticks) in SKILL.md unless the person asked for it." },
  { check: "scripts", text: "Ship a script file only when the skill needs it, and say in the note what it does." },
  { check: "note", text: "The note says what changed and the source it came from, in one line the owner can judge." },
];

/** The protocol as Claude is told it, wherever it may send a skill. */
export const SKILL_PROTOCOL_TEXT = [
  "Before you send, check the skill against the standard (the dashboard checks the same when it arrives and shows the owner the result):",
  ...SKILL_PROTOCOL.map((p, i) => `${i + 1}. ${p.text}`),
  "Fix what fails before sending. If a rule cannot be met, say which and why in the note.",
].join("\n");

export interface TemplateFile { path: string; content: string }

/**
 * The files of a new skill in the recommended layout.
 *
 * `subject` is the words a person would use ("Next.js"); placeholders the author must replace are
 * written `<like this>`.
 * >>> WHY the description holds a placeholder in angle brackets: the library refuses a description
 * with anything that looks like a tag (`checkSkillMd`). So a template uploaded unchanged is refused
 * with a reason, instead of becoming a skill that tells Claude nothing.
 */
export function skillTemplate(o: { name?: string; subject?: string } = {}): TemplateFile[] {
  const name = o.name && checkSkillName(o.name).ok ? o.name : TEMPLATE_NAME;
  const subject = (o.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "<Subject>";
  const skillMd = [
    "---",
    `name: ${name}`,
    `description: Use when <the kind of task this skill is for>. Covers <the main topics> of ${subject}. Read index.md first.`,
    "---",
    `# ${subject}`,
    "",
    `<One paragraph: what this skill is for, and when Claude should use it.>`,
    "",
    "## How to read this skill",
    "",
    "1. Read `index.md`. It lists every topic in one table: the topic, its file, and one line on what it answers.",
    "2. Open only the topic files the task needs (`topics/<topic>.md`). Do not read the whole skill.",
    `3. \`learn/\` is a guide for a person who is new to ${subject}, from the first step to expert. Use it when you teach or explain, not when you build.`,
    "",
    "## Rules that always apply",
    "",
    "- <A rule to follow every time, with its reason.>",
    "",
    "## Keeping this skill current",
    "",
    "- Facts come from the official sources listed in `index.md`, each with the date it was checked.",
    "- When you learn something new while working, propose an update with `phd_save_skill`, or with `phd_publish_skill` (mode merge) where that tool is not offered: change the topic file, add a row to `index.md` for a new topic, and say in the note what changed and the source it came from. It is an update request: the owner publishes it.",
    "",
  ].join("\n");

  const index = [
    `# ${subject} — index`,
    "",
    "Read this first, then open only the files the task needs.",
    "",
    "## Topics",
    "",
    "| Topic | File | What it answers |",
    "| --- | --- | --- |",
    "| <Topic one> | topics/topic-one.md | <one line> |",
    "| <Topic two> | topics/topic-two.md | <one line> |",
    "",
    `## Learning path (for a person new to ${subject})`,
    "",
    "| Part | File | Level | Needs first |",
    "| --- | --- | --- | --- |",
    "| 1. Start here | learn/01-start-here.md | Beginner | nothing |",
    "| 2. <Next part> | learn/02-next-part.md | Beginner | part 1 |",
    "",
    "## Sources",
    "",
    "| Source | Address | Checked |",
    "| --- | --- | --- |",
    "| <The official documentation> | <https address> | <YYYY-MM-DD> |",
    "",
  ].join("\n");

  const topic = (title: string) => [
    `# ${title}`,
    "",
    "<One line: the question this topic answers.>",
    "",
    "## When it applies",
    "",
    "## How to do it",
    "",
    "## Mistakes to avoid",
    "",
    "## Sources",
    "",
    "- <Official page> — <https address>, checked <YYYY-MM-DD>",
    "",
  ].join("\n");

  const part = (n: number, title: string, needs: string, next: string | null) => [
    `# Part ${n} — ${title}`,
    "",
    `Level: beginner · Needs first: ${needs} · Time: about <N> minutes`,
    "",
    "## What you will be able to do",
    "",
    "## Words you will meet",
    "",
    "| Word | What it means |",
    "| --- | --- |",
    "| <word> | <plain meaning> |",
    "",
    "## Steps",
    "",
    "1. <One small step, and what you should see after it.>",
    "",
    "## Check yourself",
    "",
    "- <A question the reader can answer once the part is done.>",
    "",
    next ? `Next: ${next}` : "This is the last part so far.",
    "",
  ].join("\n");

  return [
    { path: "SKILL.md", content: skillMd },
    { path: "index.md", content: index },
    { path: "topics/topic-one.md", content: topic("<Topic one>") },
    { path: "topics/topic-two.md", content: topic("<Topic two>") },
    { path: "learn/01-start-here.md", content: part(1, "Start here", "nothing", "Part 2 — learn/02-next-part.md") },
    { path: "learn/02-next-part.md", content: part(2, "<Next part>", "part 1", null) },
  ];
}
