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

/**
 * The lines that tell Claude to load the skills a prompt names — appended wherever such a prompt
 * is handed over (the composed work prompt, the Prompt tab's copy). Empty when it names none.
 */
export function skillsToLoad(text: string): string {
  const names = skillRefsIn(text);
  if (!names.length) return "";
  return [
    "## Skills this prompt names",
    "",
    `Load each from the App global skills before you start: ${names.map((n) => `phd_get_skill { name: "${n}" }`).join(", ")}. Read a skill's index.md first when it has one, then only the files the task needs. If one cannot be loaded, say so and go on without it.`,
  ].join("\n");
}
