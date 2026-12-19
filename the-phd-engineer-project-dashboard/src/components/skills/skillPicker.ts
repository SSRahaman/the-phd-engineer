import { fold } from "@/lib/search/text";
import { skillRefText } from "@/lib/skills/refs";

/**
 * Everything the `//` skill picker DECIDES, without React or a browser: when typing opens it,
 * which skills it shows and in which order, what each key does, what is inserted, and what a
 * screen reader is told. `MarkdownEditor.tsx` only draws this.
 *
 * The owner's words (19 Dec 2026): "in the project prompt section when user use // the skill
 * searchable dropdown will appear … as per available skills in object storage".
 *
 * >>> WHY its own file: this machine has no browser to look at the picker in. What can be proven
 * without one is proven here, by `test/skillPicker.test.ts` — the same split as the command
 * palette (`shell/paletteModel.ts`).
 * >>> RULE: `//` opens the picker only at the start of a word (so `https://` never does), and
 * never inside a fenced code block (where `//` starts a comment). Inside inline code the
 * reference is inserted without its own backticks, so the code span is not broken in two.
 * >>> RULE: the order of `matchSkills` IS the order on screen, and the arrow keys walk it.
 */

export interface PickerSkill { name: string; title: string; description: string }

/** Where `//` was typed: `from` is the index of the first slash; `query` is what follows it. */
export interface SkillTrigger { from: number; query: string; inCode: boolean }

/** Rows shown at once. More matches are reached by typing more of the name. */
export const PICKER_ROWS = 8;
const QUERY_MAX = 64;

/* `//` after a space, a line start, an opening bracket or a backtick (inside inline code). */
const TRIGGER = new RegExp(`(^|[\\s(\\[\`])//([A-Za-z0-9-]{0,${QUERY_MAX}})$`);
const FENCE = /^ {0,3}(```|~~~)/;

/** Is the caret inside a fenced code block? (an odd number of fence lines before it) */
function inFence(before: string): boolean {
  let open = false;
  for (const line of before.split("\n").slice(0, -1)) if (FENCE.test(line)) open = !open;
  return open;
}

/** `//` + a partial name right before the caret, at the start of a word, outside fenced code — or null. */
export function findTrigger(text: string, caret: number): SkillTrigger | null {
  if (caret < 2 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const m = TRIGGER.exec(before);
  if (!m || inFence(before)) return null;
  const from = caret - m[2].length - 2;
  const lineStart = before.lastIndexOf("\n", from - 1) + 1;
  // An odd number of backticks earlier on the line: the caret is inside an inline code span.
  const ticks = (before.slice(lineStart, from).match(/`/g) ?? []).length;
  return { from, query: m[2], inCode: ticks % 2 === 1 };
}

/**
 * The skills a query finds, best first: the name starts with it, then the name holds it, then the
 * title, then the description. Ties in name order. Nothing typed: every skill, by name.
 * Case and accents do not matter (`fold`, the search's own).
 */
export function matchSkills(skills: readonly PickerSkill[], query: string, max = PICKER_ROWS): { shown: PickerSkill[]; total: number } {
  const q = fold(query.trim());
  const rankOf = (s: PickerSkill): number => {
    if (!q) return 0;
    const name = fold(s.name);
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    if (fold(s.title).includes(q)) return 2;
    if (fold(s.description).includes(q)) return 3;
    return -1;
  };
  const ranked = skills
    .map((s) => ({ s, r: rankOf(s) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || (a.s.name < b.s.name ? -1 : a.s.name > b.s.name ? 1 : 0))
    .map((x) => x.s);
  return { shown: ranked.slice(0, max), total: ranked.length };
}

export type PickerKey = { type: "move"; index: number } | { type: "pick"; index: number } | { type: "close" } | null;

/**
 * What a key does while the picker is open. null: the key is the text field's own (it types, or
 * moves the caret). Up and Down move and wrap; Enter and Tab insert the selected skill; Esc closes.
 * >>> WHY Enter does nothing to a picker with no rows: then the person means a new line.
 */
export function pickerKey(key: string, index: number, count: number): PickerKey {
  if (key === "Escape") return { type: "close" };
  if (count === 0) return null;
  if (key === "ArrowDown") return { type: "move", index: (index + 1) % count };
  if (key === "ArrowUp") return { type: "move", index: (index - 1 + count) % count };
  if (key === "Enter" || key === "Tab") return { type: "pick", index: Math.min(Math.max(index, 0), count - 1) };
  return null;
}

/**
 * The text after a skill is chosen: `//query` becomes the reference (`` `skill:nextjs` ``), then a
 * space unless one is already there. Returns the new text and where the caret goes.
 */
export function applyPick(text: string, caret: number, t: SkillTrigger, name: string): { text: string; caret: number } {
  const ref = skillRefText(name, t.inCode);
  const after = text.slice(caret);
  const insert = /^\s/.test(after) || (t.inCode && after.startsWith("`")) ? ref : `${ref} `;
  return { text: text.slice(0, t.from) + insert + after, caret: t.from + insert.length };
}

export type PickerLoad = "loading" | "ready" | "failed";

/** The sentence the editor's live region speaks while the picker is open. Keys in words. */
export function pickerStatus(load: PickerLoad, query: string, found: { shown: readonly unknown[]; total: number }, inLibrary: number): string {
  if (load === "loading") return "Loading skills";
  if (load === "failed") return "The skills could not be loaded. Esc closes.";
  if (inLibrary === 0) return "No skill is published yet. Add one on the App global skills page. Esc closes.";
  if (found.total === 0) return `No skill matches "${query}". Esc closes.`;
  const n = found.total === 1 ? "1 skill matches" : `${found.total} skills match`;
  const more = found.total > found.shown.length ? `, ${found.shown.length} shown; type more of the name` : "";
  return `${n}${more}. Up and Down choose, Enter inserts, Esc closes.`;
}

/**
 * The list the picker offers, from `GET /api/skills?published=1&state=published`: published skills
 * only, each field text and short, by name. Anything else in the answer is ignored.
 * >>> WHY so careful with an answer from our own server: the title and description are words
 * someone wrote into a SKILL.md; they are drawn as text and cut short, and a row without a valid
 * published version is never offered (Claude could not load it).
 */
export function toPickerSkills(answer: unknown): PickerSkill[] {
  const rows = (answer as { skills?: unknown })?.skills;
  if (!Array.isArray(rows)) return [];
  const out: PickerSkill[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.name) || !r.published) continue;
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
    out.push({ name: r.name, title: text(r.title, 80) || r.name, description: text(r.description, 160) });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
