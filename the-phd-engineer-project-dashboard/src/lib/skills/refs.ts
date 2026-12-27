import { SKILL_NAME_RE } from "./contract";

/**
 * A REFERENCE to a skill inside a prompt, a card or any other text a person writes for Claude:
 * `skill:<name>`, as the `//` picker in the prompt editor inserts it (as inline code in markdown,
 * `` `skill:nextjs` ``).
 *
 * >>> WHY this form and not a link or a stored node: the standing prompt is stored as MARKDOWN and
 * travels as plain text — copied whole from the Prompt tab, composed by `phd_work_prompt`, and a
 * card's body is stripped of its HTML before it becomes part 2. A reference must read the same
 * in all of them, to a person and to Claude. `skill:nextjs` survives every one of those, says
 * what it is without a legend, and is found again here by one expression.
 * >>> RULE: a name is only taken when it is a whole token (`skill:` not glued to a word before it,
 * the name not running on into more name characters), so `myskill:x` or a URL is never read as one.
 * No `node:` import: the browser (the Prompt tab's copy, the picker) and the server share this.
 */

export const SKILL_REF_PREFIX = "skill:";

const REF = /(?<![A-Za-z0-9_:/.-])skill:([a-z0-9][a-z0-9-]{0,63})(?![a-z0-9-])/g;

/** The text the picker inserts for one skill: inline code in markdown, bare inside code already. */
export function skillRefText(name: string, inCode = false): string {
  return inCode ? `${SKILL_REF_PREFIX}${name}` : `\`${SKILL_REF_PREFIX}${name}\``;
}

/** Every skill a text names, once each, in the order first named. At most `max`. */
export function skillRefsIn(text: string, max = 20): string[] {
  const out: string[] = [];
  REF.lastIndex = 0;
  for (let m = REF.exec(text); m && out.length < max; m = REF.exec(text)) {
    const name = m[1];
    if (SKILL_NAME_RE.test(name) && !name.endsWith("-") && !out.includes(name)) out.push(name);
  }
  return out;
}

/** What a project's prompt knows about skills beside its own text. Read with the prompt, never stored in it. */
export interface PromptSkills {
  /** Skills Claude used in this project, without the removed ones. */
  used: string[];
  /** Skills the person took off the list. The stack guess does not bring one back. */
  removed: string[];
  /** Skills that fit the project's stack. */
  stack: string[];
  /** Every published skill: the only names a prompt may tell Claude to load. */
  published: string[];
}

export const NO_PROMPT_SKILLS: PromptSkills = { used: [], removed: [], stack: [], published: [] };

/** The most skills one prompt asks for. Each is read before the work, so a longer list costs more than it helps. */
export const PROMPT_SKILLS_MAX = 8;

/** The working method itself. Every prompt has it already, through the SOP. */
const METHOD_SKILL = "the-phd-engineer";

/**
 * The skills one prompt asks for: those its text names, those used in the project, those that fit
 * the stack. When there are too many, they are kept in that order.
 *
 * >>> RULE: published only, and sorted by name with no date and no count. The same project must give
 * the same text from prompt to prompt, or a copy looks changed when nothing is.
 * >>> WHY a name in the text wins over `removed`: the person wrote it there, for this work.
 */
export function promptSkillNames(text: string, known: PromptSkills): string[] {
  const published = new Set(known.published);
  const removed = new Set(known.removed);
  const byName = (names: string[]) => names.filter((n) => !removed.has(n)).sort();
  const all = new Set([...skillRefsIn(text), ...byName(known.used), ...byName(known.stack)]);
  return [...all].filter((n) => published.has(n) && n !== METHOD_SKILL).slice(0, PROMPT_SKILLS_MAX).sort();
}

/** Why the prompt does not name a skill of the project's list: the working method is asked for elsewhere, no such skill is published, or the list is full. */
export type LeftOut = "method" | "unpublished" | "full";

/** Null when the prompt names it. `named` is what `promptSkillNames` answers for its text. */
export function leftOut(name: string, named: readonly string[], published: readonly string[]): LeftOut | null {
  if (named.includes(name)) return null;
  return name === METHOD_SKILL ? "method" : published.includes(name) ? "full" : "unpublished";
}

/**
 * The block that tells Claude which skills to load, added wherever a prompt is handed over (the
 * composed work prompt, the briefing, the Prompt tab's copy). Empty when there is none.
 */
export function skillsToLoad(text: string, known: PromptSkills): string {
  const names = promptSkillNames(text, known);
  if (!names.length) return "";
  return [
    "## Load these skills before you start",
    "",
    ...names.map((n) => `- \`${n}\``),
    "",
    "If a skill is installed on this computer, load it with the Skill tool. Otherwise call `phd_get_skill` with its name. Read a skill's index.md first when it has one, then only the files the task needs. If one cannot be loaded, say so and go on without it.",
  ].join("\n");
}

/**
 * What follows part 3 when the prompt asks for skills.
 * >>> WHY not one of the standing rules: those go into every project's SOP file, and this sentence
 * means nothing without the list above.
 */
export const SKILL_UPDATE_LINE = "If this work taught you something one of these skills does not hold, update that skill with a note saying what changed. It waits for the owner.";

/** Part 3 as it is handed over: with the sentence about updating, once, when the prompt asks for skills. */
export function withSkillUpdate(after: string, load: string): string {
  return load && !after.includes(SKILL_UPDATE_LINE) ? `${after}\n\n${SKILL_UPDATE_LINE}` : after;
}
