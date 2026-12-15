import { humanBytes } from "../fmt";
import { SKILL_LIMITS, isTextPath, type SkillCommitResult, type SkillDetail, type SkillFile, type SkillsList, type SkillTextRead } from "./contract";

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
      : "The library has no published skill that matches.",
  };
}

/** phd_get_skill: what the skill is for, its files, and SKILL.md — the model's first call for a skill. */
export function skillForModel(d: SkillDetail): string {
  const name = d.skill.name;
  const head = [
    `Skill: ${name} (${d.shown?.label ?? "no version"}, ${count(d.files.length, "file")}, ${humanBytes(d.skill.bytes)})`,
    `When to use: ${d.skill.description}`,
    "",
    "Files in the library (path, size). They are NOT on this computer; read one only when SKILL.md sends you to it:",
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
  const blocked = r.flags.length ? { flags: r.flags } : {};
  if (r.unchanged) return { skill: r.skill.name, version: r.version.label, unchanged: true, note: "The library already holds exactly these files. Nothing was saved." };
  return {
    skill: r.skill.name,
    version: r.version.label,
    files: r.version.files,
    size: humanBytes(r.version.bytes),
    published: r.published,
    ...blocked,
    note: r.published
      ? "Published. Claude and every linked device get this version from now on."
      : "Saved, NOT published. Nothing uses this version until a person opens Skills on the dashboard and publishes it. Tell the user it is waiting for them; you cannot publish it yourself.",
  };
}

/**
 * The block the session START brief ends with: which skills exist, so Claude can ask for one.
 *
 * >>> WHY names and a clipped description, never a skill's text: the brief is injected into every
 * session whether or not a skill is needed. A hundred characters is enough to recognise "this task
 * matches that skill"; the skill itself is loaded with `phd_get_skill` only when one does. That is
 * what keeps a large library free until it is used.
 * >>> RULE: published skills only (the caller passes them), in name order, and never more than
 * `budget` characters — when the list does not fit, it ends with how many are left and the tool
 * that lists them. Too little room for even one skill → no block at all, never half a line.
 * >>> RESTRICTION: a description is text someone wrote into a SKILL.md. It is flattened to one
 * line and clipped here, so no skill can push its own instructions into the brief.
 */
export function skillsBriefBlock(skills: readonly { name: string; description: string }[], budget: number = SKILL_LIMITS.briefChars): string {
  if (!skills.length) return "";
  const head = "## Skills in the cloud library\nLoad one only when the task matches it: phd_get_skill { name }.";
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
