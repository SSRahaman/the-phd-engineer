/*
  The inline half of Markdown: code, links, pictures, bold and italics in one run of text. Shared by
  the reader (markdown.ts) and the document editor's paste handler (mdToHtml.ts), so a sentence
  looks the same in both.

  >>> WHY a scanner and not a pattern for each mark: bold can hold italics ("**ONE card in *Working
  on it* at a time.**"). A pattern that stops at the next * loses that sentence, and one that does
  not can take minutes on a page of unclosed marks. The scanner reads each * and _ once.

  >>> RULE: code, links and pictures are set aside before * and _ are read. `a*b` and a web address
  can hold those characters, and nothing inside them is formatting.

  >>> RESTRICTION: this returns HTML built from ESCAPED text, but it does not check where a link
  leads. The caller's rules decide which addresses are accepted, and markdown.ts still sanitises.
*/

import { stripTags } from "./longText";

/** One thing to set aside. `label` is formatted text; `plain` and `target` are safe inside double quotes. */
export interface InlineRule {
  find: RegExp;
  html: (part: { label: string; plain: string; target: string }) => string;
}

export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The other way, for an address that was read from escaped text. */
export const unescapeHtml = (s: string): string => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const NUL = "\u0000";
const HELD = new RegExp(`${NUL}(\\d+)${NUL}`, "g");
/** How many unclosed marks a closing one looks back over. A page of nothing but marks must not take minutes. */
const NEAREST = 8;
const IN_WORD = /[\p{L}\p{N}_]/u;

/** A run of * or _ that can still be closed. `left` marks are unused, and `tags` are the ones that were. */
interface Mark { char: string; length: number; left: number; both: boolean; slot: number; tags: string }

/** `*italics*`, `_italics_`, `**bold**`, and each inside the other. A mark without a partner stays as typed. */
function emphasis(text: string): string {
  const out: string[] = [];
  const open: Mark[] = [];
  /** Where the marks of each character are in `open`, so a match is found without searching. */
  const places: Record<string, number[]> = { "*": [], _: [] };
  let from = 0;
  for (const m of text.matchAll(/\*+|_+/g)) {
    const run = m[0], char = run[0];
    const before = text.charAt(m.index - 1) || " ", after = text.charAt(m.index + run.length) || " ";
    out.push(text.slice(from, m.index));
    from = m.index + run.length;
    let opens = after.trim() !== "", closes = before.trim() !== "";
    // snake_case and __init__ are names, not formatting.
    if (char === "_") {
      opens = opens && run.length === 1 && !IN_WORD.test(before);
      closes = closes && run.length === 1 && !IN_WORD.test(after);
    }
    let left = run.length;
    while (closes && left > 0) {
      // "*a**b**c*": the ** in the middle belong to each other, not to the * around them (CommonMark's rule of three).
      const at = places[char].slice(-NEAREST).findLast((n) =>
        !((open[n].both || opens) && (open[n].length + run.length) % 3 === 0 && run.length % 3 !== 0));
      if (at === undefined) break;
      const mark = open[at];
      for (const skipped of open.splice(at + 1)) places[skipped.char].pop();
      const used = left > 1 && mark.left > 1 ? 2 : 1, tag = used === 2 ? "strong" : "em";
      left -= used;
      mark.left -= used;
      mark.tags = `<${tag}>${mark.tags}`;
      out[mark.slot] = char.repeat(mark.left) + mark.tags;
      out.push(`</${tag}>`);
      if (mark.left === 0) { open.pop(); places[char].pop(); }
    }
    if (left === 0) continue;
    out.push(char.repeat(left));
    if (opens) places[char].push(open.push({ char, length: run.length, left, both: closes, slot: out.length - 1, tags: "" }) - 1);
  }
  return out.join("") + text.slice(from);
}

export function inlineMarkdown(source: string, rules: readonly InlineRule[]): string {
  const held: string[] = [];
  const hold = (html: string): string => `${NUL}${held.push(html) - 1}${NUL}`;
  const back = (s: string): string => s.replace(HELD, (_m, n: string) => back(held[Number(n)] ?? ""));
  const plain = (s: string): string => stripTags(back(s), "").replace(/"/g, "&quot;");

  let text = escapeHtml(source.replaceAll(NUL, ""))
    .replace(/```([^`]+)```|`([^`]+)`/g, (_m, three?: string, one?: string) => hold(`<code>${three ?? one}</code>`))
    // A backslash before a sign means the sign itself: "1 fail \\*".
    .replace(/\\([!-/:-@[-`{-~])/g, (_m, sign: string) => hold(sign));
  for (const rule of rules) {
    text = text.replace(rule.find, (_m, label: string, target?: unknown) =>
      hold(rule.html({ label: emphasis(label), plain: plain(label), target: typeof target === "string" ? plain(target) : "" })));
  }
  return back(emphasis(text));
}

/**
 * Put `[before, after, words when nothing is selected]` around the selection. `select` is what to select next.
 *
 * >>> RULE: the marks go around the words and the spaces stay outside. A double-click on Windows selects the
 * space after a word, and "**Note: **" is not bold: `emphasis` reads a mark after a space as an opening one.
 */
export function wrapSelection(value: string, from: number, to: number, [pre, post, words]: readonly [string, string, string]): { value: string; select: [number, number] } {
  const picked = value.slice(from, to);
  // A block of code keeps the indent of its first line.
  const text = pre.endsWith("\n") ? picked : picked.trim();
  const at = from + (text === picked ? 0 : picked.length - picked.trimStart().length);
  const inner = text || words;
  return { value: value.slice(0, at) + pre + inner + post + value.slice(at + text.length), select: [at + pre.length, at + pre.length + inner.length] };
}
