import { humanBytes } from "../fmt";
import { indexPath, lacksIndex } from "./content";
import { standardChecks, SKILL_LIMITS, isTextPath, type SkillCommitResult, type SkillDetail, type SkillFile, type SkillsList, type SkillTextRead } from "./contract";
import { SKILL_LAYOUT_TEXT, SKILL_PROTOCOL_TEXT } from "./layout";

/**
 * How a skill is shown to Claude over MCP: the words, the order and the size of each answer.
 * Pure functions (no store, no request) so the exact text a model receives is tested directly.
 *
 * >>> WHY this is its own file and not JSON straight from the routes: this is the "call when
 * required" half of the library. A skill can hold thousands of files and gigabytes; a model's
 * context cannot. So each answer carries the least that lets Claude decide its next step —
 * the description first, then SKILL.md, then one file a part at a time — and always says how to
 * get the rest. The dashboard's screens want the opposite (everything, structured), so they read
 * the routes' own JSON.
 *
 * >>> RULE: every answer fits `MODEL_BUDGET`, cut at a line and never in the middle of one, and
 * an answer that was cut ends with the exact call that continues it.
 */

/** Characters one answer may hold. The MCP layer cuts blindly at 60,000; staying under it means nothing is cut mid-line. */
export const MODEL_BUDGET = 56_000;
/** A description in the LIST is cut here; phd_get_skill gives it whole. */
const LIST_DESCRIPTION_CHARS = 400;
/** File paths listed by phd_get_skill before "…and N more". */
const FILES_SHOWN = 200;
/** What SKILL.md is always left, however long the file list is. */
const SKILL_MD_MIN = 30_000;

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const callText = (tool: string, args: Record<string, string | number>): string =>
  `${tool} { ${Object.entries(args).map(([k, v]) => `${k}: ${typeof v === "number" ? v : JSON.stringify(v)}`).join(", ")} }`;

export interface SkillListForModel {
  skills: { name: string; whenToUse: string; version: string; files: number; size: string; tags?: string[] }[];
  /** skills that matched but did not fit this answer */
  more?: string;
  next: string;
}

/** phd_list_skills: every published skill, one short row each. */
export function listForModel(list: SkillsList): SkillListForModel {
  const skills: SkillListForModel["skills"] = [];
  let used = 0;
  let left = 0;
  for (const s of list.skills) {
    if (!s.published) continue; // asked with published=1, so this is only a second lock
    const row = { name: s.name, whenToUse: cut(s.description, LIST_DESCRIPTION_CHARS), version: s.published.label, files: s.files, size: humanBytes(s.bytes), ...(s.tags.length ? { tags: s.tags } : {}) };
    const size = JSON.stringify(row).length + 8;
    if (used + size > MODEL_BUDGET - 1000) { left++; continue; }
    used += size;
    skills.push(row);
  }
  return {
    skills,
    ...(left ? { more: `${count(left, "more skill")} matched and did not fit. Narrow the list with \`query\` or \`tag\`.` } : {}),
    next: skills.length
      ? "When a task matches a skill's whenToUse, load it with phd_get_skill { name } and follow it. Do not load a skill the task does not need."
      : MISSING_SKILL,
  };
}

/**
 * What Claude is told when the App global skills hold nothing that fits.
 *
 * >>> WHY "offer, then write" and not "write": the owner's words are "if any skills missing claude
 * ask for research and add skills". Researching a subject well takes a while and is not what the
 * person asked for in the middle of another task, so Claude says what is missing and offers; when
 * the person agrees, or when writing that knowledge down IS the task, it researches and proposes.
 * >>> RULE: a proposal is only a proposal — `phd_publish_skill` saves it as an update request and
 * the OWNER publishes it (ADR-016). This text must never suggest otherwise.
 * >>> The layout and the standard are both given here, in full: this is the one answer Claude gets
 * at the moment it decides to write a skill, and "check it against the standard" with no standard
 * beside it would be an instruction nobody can follow.
 */
export const MISSING_SKILL = [
  "No published skill in the App global skills matches.",
  "If the task needs one, tell the person which skill is missing and offer to write it. When they agree, or when writing it is the task: research the subject at its official sources (note each address and the date you checked it), write the skill in the layout below, check it against the standard that follows, and send it with phd_save_skill, which also keeps it on this computer, or with phd_publish_skill where that tool is not offered. It is an update request: it waits until the owner publishes it.",
  SKILL_LAYOUT_TEXT,
  SKILL_PROTOCOL_TEXT,
].join("\n");

/** phd_get_skill: what the skill is for, its files, and SKILL.md — the model's first call for a skill. */
export function skillForModel(d: SkillDetail): string {
  const name = d.skill.name;
  const head = [
    `Skill: ${name} (${d.shown?.label ?? "no version"}, ${count(d.files.length, "file")}, ${humanBytes(d.skill.bytes)})`,
    `When to use: ${d.skill.description}`,
    "",
    ...readingOrder(name, d.files),
    "Files in the library (path, size). They are NOT on this computer; read one only when SKILL.md or the index sends you to it:",
  ];
  const files: string[] = [];
  let filesChars = 0;
  for (const f of d.files) {
    const line = `  ${f.path}  ${humanBytes(f.size)}${isTextPath(f.path) ? "" : "  (not text)"}`;
    if (files.length >= FILES_SHOWN || filesChars + line.length > MODEL_BUDGET - SKILL_MD_MIN - 2000) break;
    files.push(line);
    filesChars += line.length + 1;
  }
  if (files.length < d.files.length) {
    files.push(`  …and ${count(d.files.length - files.length, "more file")}. Find one with ${callText("phd_search_skill", { name, query: "…" })}.`);
  }
  const how = ["", `Read a file: ${callText("phd_read_skill_file", { name, path: "…" })}.`, "", "─── SKILL.md ───"];
  const before = [...head, ...files, ...how].join("\n");

  const lines = d.skillMd.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const room = MODEL_BUDGET - before.length - 200;
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > room) break;
    kept.push(line);
    used += line.length + 1;
  }
  const tail = kept.length < lines.length
    ? `\n─── SKILL.md continues at line ${kept.length + 1} of ${lines.length}: ${callText("phd_read_skill_file", { name, path: "SKILL.md", startLine: kept.length + 1 })} ───`
    : "";
  return `${before}\n${kept.join("\n")}${tail}`;
}

/**
 * How to find one's way in THIS skill, said before its files: the index first when there is one;
 * in a large skill without one, a search before any read.
 *
 * >>> WHY it is said here, in the answer, and not only in the instructions: this is the moment
 * Claude decides what to read next, and the instructions may be far back in its context. An index
 * makes a skill of any size cost one table plus the one topic a task needs (layout.ts).
 */
function readingOrder(name: string, files: SkillDetail["files"]): string[] {
  const index = indexPath(files);
  if (index) return [`Index: ${callText("phd_read_skill_file", { name, path: index })} lists every topic and its file. After SKILL.md (below), read the index first, then only the topic files the task needs; never the whole skill.`, ""];
  if (lacksIndex(files)) return [`This skill is large and has no index.md: find the file you need with ${callText("phd_search_skill", { name, query: "…" })} before you read one.`, ""];
  return [];
}

/** phd_read_skill_file: part of one text file, each line numbered, and the call that reads on. */
export function fileTextForModel(name: string, r: SkillTextRead): string {
  const lines = r.text.split("\n");
  const expected = r.endLine - r.startLine + 1;
  if (lines.length > Math.max(expected, 0) && lines[lines.length - 1] === "") lines.pop();
  if (!lines.length || expected <= 0) return `${name}/${r.path} (${humanBytes(r.bytes)}): nothing at line ${r.startLine}${r.totalLines !== null ? ` — the file has ${count(r.totalLines, "line")}` : ""}.`;

  const out: string[] = [];
  let used = 200;
  for (let i = 0; i < lines.length; i++) {
    const line = `${r.startLine + i}\t${lines[i]}`;
    if (used + line.length + 1 > MODEL_BUDGET && out.length) break;
    out.push(line);
    used += line.length + 1;
  }
  const last = r.startLine + out.length - 1;
  const whole = out.length === lines.length;
  const atEnd = whole && r.nextOffset === null;
  const of = r.totalLines !== null ? ` of ${r.totalLines.toLocaleString("en-US")}` : "";
  const header = `${name}/${r.path} — lines ${r.startLine}–${last}${of} (${humanBytes(r.bytes)})`;
  // The byte offset is only right for the part the server chose; a part cut again here continues by line.
  const next = atEnd ? "(end of file)"
    : `(more: ${callText("phd_read_skill_file", { name, path: r.path, startLine: last + 1, ...(whole && r.nextOffset !== null ? { offset: r.nextOffset } : {}) })})`;
  return `${header}\n${out.join("\n")}\n${next}`;
}

/** phd_read_skill_file on a file that is not text: say what it is and how to get it. Never its bytes. */
export function binaryFileForModel(name: string, file: SkillFile): string {
  return [
    `${name}/${file.path} is not a text file (${humanBytes(file.size)}), so it is not read into this conversation.`,
    `To use it, install the skill on this computer from a terminal: phd skills install ${name}`,
    `(or fetch this one file: phd skills fetch ${name} ${file.path}).`,
  ].join("\n");
}

/** phd_publish_skill: what happened, and — said plainly — whether anything uses it yet. */
export function commitForModel(r: SkillCommitResult): Record<string, unknown> {
  if (r.unchanged) return { skill: r.skill.name, version: r.version.label, unchanged: true, note: "The library already holds exactly these files. Nothing was saved." };
  // The same lines the owner is shown on the request's page, so Claude and the owner read one verdict.
  const look = standardChecks(r.version, !r.skill.published).filter((c) => !c.ok);
  return {
    skill: r.skill.name,
    version: r.version.label,
    files: r.version.files,
    size: humanBytes(r.version.bytes),
    published: r.published,
    ...(r.flags.length ? { flags: r.flags } : {}),
    checks: look.length === 0 ? "Passed every standard check." : look.map((c) => `${c.label}: ${c.text}`),
    note: r.published
      ? "Published. Claude and every linked device get this version from now on."
      : `Saved as an update request, NOT published. Nothing uses this version until the owner opens App global skills on the dashboard and publishes it. Tell the user it is waiting for the owner; you cannot publish it yourself.${look.length ? " The owner is shown the checks above: fix what you can and send it again." : ""}`,
  };
}

/**
 * The block the session START brief ends with: which skills exist, so Claude can ask for one.
 *
 * >>> WHY names and a clipped description, never a skill's text: the brief is injected into every
 * session whether or not a skill is needed. A hundred characters is enough to recognise "this task
 * matches that skill"; the skill itself is loaded with `phd_get_skill` only when one does. That is
 * what keeps a large library free until it is used.
 * >>> RULE: published skills only (the caller passes them), those `usedHere` in the project first, each
 * group in name order, and never more than
 * `budget` characters — when the list does not fit, it ends with how many are left and the tool
 * that lists them. Too little room for even one skill → no block at all, never half a line.
 * >>> RESTRICTION: a description is text someone wrote into a SKILL.md. It is flattened to one
 * line and clipped here, so no skill can push its own instructions into the brief.
 */
export function skillsBriefBlock(skills: readonly { name: string; description: string }[], budget: number = SKILL_LIMITS.briefChars, usedHere: readonly string[] = []): string {
  if (!skills.length) return "";
  // First, because a long library does not fit: the skills this project works with must be the ones that do.
  const own = new Set(usedHere);
  skills = [...skills.filter((s) => own.has(s.name)), ...skills.filter((s) => !own.has(s.name))];
  const head = "## App global skills\nLoad one only when the task matches it: phd_get_skill { name }. Read its index.md first when it has one.";
  const lineOf = (s: { name: string; description: string }): string =>
    `- ${s.name}: ${cut(s.description.replace(/\s+/g, " ").trim(), SKILL_LIMITS.briefDescriptionChars)}`;
  const tailOf = (left: number): string => `…and ${left} more: phd_list_skills`;
  const lines: string[] = [];
  let used = head.length;
  for (let i = 0; i < skills.length; i++) {
    const line = lineOf(skills[i]);
    const left = skills.length - i - 1;
    // Room for this line AND, unless it is the last, for the "…and N more" line that may have to follow it.
    const need = line.length + 1 + (left > 0 ? tailOf(left).length + 1 : 0);
    if (used + need > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return "";
  const left = skills.length - lines.length;
  return [head, ...lines, ...(left > 0 ? [tailOf(left)] : [])].join("\n");
}
