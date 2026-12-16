/**
 * Fit a skill's `description` inside the limits Claude sets for it.
 *
 * The Agent Skills format allows a description of at most 1,024 characters with no XML tags, and the
 * packaging check Anthropic ships with its skill-creator refuses any `<` or `>` in it. Claude Code is
 * more forgiving on one machine, but claude.ai, the API and this project's own Skills library all
 * refuse a skill that breaks either rule. Skills written for one machine drift past the limit easily:
 * 58 of the 68 skills mirrored into this package did.
 *
 * >>> WHY this is code and not a one-off edit: the mirrored families are REGENERATED from
 * `~/.claude/skills` by scripts/sync-skills.mjs, which replaces each mirrored copy with the installed one. An edit
 * made by hand to a bundled copy is gone at the next sync. So the sync calls `fitSkillMd` on every
 * copy it makes, and test/skill-description.test.mjs fails if a bundled description breaks a limit.
 *
 * >>> RULE: this never touches the original under `~/.claude/skills`. Only the bundled copy changes.
 *
 * What it does, in order, and stops as soon as the text fits:
 *   1. the hand edits for that skill (scripts/description-edits.mjs), for wording only a person can
 *      shorten well, and for angle brackets such as `Arc<Mutex<T>>`;
 *   2. drops parenthetical example lists from the part BEFORE the "Use ..." sentence, longest first.
 *      That sentence is what makes Claude pick the skill, so it is never cut;
 *   3. shortens the "Part of the ... collection" sentence.
 * Whatever still breaks a limit is reported, never silently truncated: a description cut mid-sentence
 * triggers worse than a long one.
 */
import { parseSkillFrontMatter } from "./skillFormat.mjs";

/** The Agent Skills limit on `description`, in characters. */
export const DESCRIPTION_MAX = 1024;
/** Column the folded block is wrapped at (plus the two-space indent). */
const WRAP = 84;

const USE_SENTENCE = /\bUse (this|it|whenever|when|for)\b/;
const COLLECTION = /Part of the \*\*(.+?) collection\*\* \(its name ends in (`[^`]+`)\) — when the user asks to ("[^"]+"), load this together with every other (`[^`]+`) skill\./g;

/** Characters as a person counts them (code points), which is how the limit is checked. */
const size = (s) => [...s].length;
const count = (n) => n.toLocaleString("en-US");

/**
 * What is wrong with a description for Claude, as plain sentences. Empty when it is fine.
 * @param {unknown} text
 * @returns {string[]}
 */
export function descriptionProblems(text) {
  if (typeof text !== "string" || !text.trim()) return ["The description is empty."];
  const out = [];
  if (size(text) > DESCRIPTION_MAX) out.push(`The description is ${count(size(text))} characters; it can be at most ${count(DESCRIPTION_MAX)}.`);
  if (/[<>]/.test(text)) out.push("The description holds an angle bracket (< or >); Claude refuses those.");
  return out;
}

/**
 * Top-level `( ... )` groups as [start, end) pairs.
 * >>> WHY text inside `code` is never a group: `ptrace(PT_DENY_ATTACH)` and `switch (builtin.os.tag)`
 * are code, and removing their brackets leaves a description that names something that does not exist.
 */
function groups(text) {
  const out = [];
  let depth = 0, start = 0, code = false;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === "`") { code = !code; continue; }
    if (code) continue;
    if (c === "(") { if (depth === 0) start = k; depth++; }
    else if (c === ")" && depth > 0) {
      depth--;
      if (depth === 0 && k + 1 - start > 4) out.push([start, k + 1]);     // "(1)" and "(2)" are list markers, not examples
    }
  }
  return out;
}

/**
 * Bring one description inside the limits.
 *
 * @param {string} text   the description as one line
 * @param {Array<[string, string]>} [edits]   hand edits: every `old` is replaced by `new`
 * @returns {{ text: string, notes: string[], stale: string[] }}
 *   `notes` says what was done; `stale` lists hand edits whose `old` text is no longer there (the
 *   original changed, so the edit needs another look).
 */
export function fitDescription(text, edits = []) {
  const notes = [], stale = [];
  let out = String(text ?? "");
  for (const [from, to] of edits) {
    if (!out.includes(from)) { stale.push(from); continue; }
    out = out.split(from).join(to);
    notes.push(`hand edit: ${from.slice(0, 60)}`);
  }
  const use = USE_SENTENCE.exec(out);
  const cut = use ? use.index : out.length;
  let head = out.slice(0, cut);
  const tail = out.slice(cut);
  while (size(head + tail) > DESCRIPTION_MAX) {
    // >>> WHY these two are kept: "(distinct from the GKE-specific skill)" tells Claude which of two
    // skills to pick, and "(its name ends in ...)" is half of the collection sentence handled below.
    const spans = groups(head).filter(([a, b]) => { const g = head.slice(a, b); return !g.includes("distinct from") && !g.includes("its name ends"); });
    if (!spans.length) break;
    let [a, b] = spans.reduce((best, s) => (s[1] - s[0] > best[1] - best[0] ? s : best));
    notes.push(`examples dropped: ${head.slice(a, b).slice(0, 60)}`);
    if (a > 0 && head[a - 1] === " ") a--;
    head = head.slice(0, a) + head.slice(b);
  }
  out = head + tail;
  if (size(out) > DESCRIPTION_MAX) {
    const shorter = out.replace(COLLECTION, "Part of the $1 collection: on $3, also load every $4 skill.");
    if (shorter !== out) { notes.push("collection sentence shortened"); out = shorter; }
  }
  return { text: out, notes, stale };
}

/** `text` as the lines of a folded YAML block, each at most `width` characters, broken only at spaces. */
export function wrapFolded(text, width = WRAP) {
  const lines = [];
  let line = "";
  for (const word of text.split(/ +/).filter(Boolean)) {
    if (line && size(line) + 1 + size(word) > width) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Fit the description of a whole `SKILL.md`. Only the description block is rewritten; every other
 * byte of the file is returned as it came.
 *
 * @param {string} md
 * @param {Array<[string, string]>} [edits]
 * @returns {{ md: string, changed: boolean, before: number, after: number, notes: string[], stale: string[], problems: string[] }}
 *   `problems` is what is still wrong AFTER fitting (empty when the description is fine).
 */
export function fitSkillMd(md, edits = []) {
  const same = (problems, n = 0) => ({ md, changed: false, before: n, after: n, notes: [], stale: [], problems });
  const fm = parseSkillFrontMatter(md);
  if (fm.error) return same([`The front matter cannot be read: ${fm.error}`]);
  const current = fm.description ?? "";
  const n = size(current);
  // >>> WHY only a `>-` block in a file with plain line endings is rewritten: that is the shape every
  // mirrored skill uses, and rewriting a quoted or literal value would mean re-quoting it correctly.
  // Any other shape is reported as it stands and left for a person.
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  if (!m) return same(descriptionProblems(current), n);
  const lines = m[1].split("\n");
  const i = lines.findIndex((l) => l.startsWith("description:"));
  if (i < 0 || lines[i].slice("description:".length).trim() !== ">-") return same(descriptionProblems(current), n);
  let j = i + 1;
  while (j < lines.length && lines[j].startsWith(" ")) j++;
  const text = lines.slice(i + 1, j).map((l) => l.trim()).join(" ");
  const fitted = fitDescription(text, edits);
  const problems = descriptionProblems(fitted.text);
  if (fitted.text === text) return { ...same(problems, n), stale: fitted.stale };
  lines.splice(i + 1, j - (i + 1), ...wrapFolded(fitted.text).map((l) => `  ${l}`));
  return {
    md: `---\n${lines.join("\n")}\n---\n${md.slice(m[0].length)}`,
    changed: true, before: size(text), after: size(fitted.text), notes: fitted.notes, stale: fitted.stale, problems,
  };
}
