/**
 * A body as the page shows it: Markdown without its signs. Pure. For a line in a list, where nothing draws the format: a result of
 * the search, an entry of Activity on Home, a place on the Files page and an SOP step in the Bin (#card1795).
 *
 * >>> WHY: the line below a result was full of `**`, `|---|` and `- [ ]`, which the page never shows (#card1661).
 * >>> RULE: signs go only where the reader (markdown.ts) takes them for signs. `a * b`, `snake_case`, `src/*.ts` and a
 * `#card12` in a sentence are words.
 * >>> RULE: a title keeps its signs. A board and a list show it as it was typed.
 * >>> RESTRICTION: a file of its own, because every page of the app loads `text.ts` (for `fold`) and none needs this.
 */
import { stripTags } from "../longText";
import { inlineMarkdown, type InlineRule } from "../mdInline";
import { isHtml } from "../sanitize";
import { plain } from "./text";

/** At the start of a line: a quote, then a heading, a list item with its box, a fence, or a line of nothing but bars and dashes. */
const LINE_SIGNS = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|`{3,}[^\n]*$|[-|:*_ \t]{3,}$)?/gm;
const TABLE_ROW = /^[ \t]*\|.*$/gm;
const NAMES: InlineRule[] = [
  { find: /!\[([^\[\]]*)\]\([^)\s]{1,2000}(?:\s[^)]{0,500})?\)/g, html: ({ label }) => label },
  // Somebody who searches for a web address has to find the text that names it.
  { find: /\[([^\[\]]+)\]\((https?:[^)\s]{1,2000})(?:\s[^)]{0,500})?\)/g, html: ({ label, target }) => `${label} (${target})` },
  { find: /\[([^\[\]]+)\]\([^)\s]{1,2000}(?:\s[^)]{0,500})?\)/g, html: ({ label }) => label },
];

const withoutSigns = (md: string): string => md
  .replace(TABLE_ROW, (row) => row.replace(/(?<!\\)\|/g, " "))
  .replace(LINE_SIGNS, "")
  // By paragraph, because a sign without its partner reaches no further. `<url>` is a word here: it stays `&lt;url&gt;`
  // until `plain` has taken the tags away and reads the signs back (#card1660).
  .split(/\n[ \t]*\n/).map((part) => stripTags(inlineMarkdown(part, NAMES), "").replaceAll("&amp;", "&")).join("\n");

export function words(raw: unknown, max = 4000): string {
  if (typeof raw !== "string" || !raw || isHtml(raw)) return plain(raw, max);
  // Signs are a small part of nearly every text, so this much is enough, and it costs a quarter of what `plain` may read.
  const near = Math.ceil(max * 1.5), shown = plain(withoutSigns(raw.slice(0, near)), max);
  return shown.length < max && raw.length > near ? plain(withoutSigns(raw.slice(0, max * 6)), max) : shown;
}
