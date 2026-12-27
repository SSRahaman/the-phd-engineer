import { escapeHtml, inlineMarkdown, unescapeHtml, type InlineRule } from "./mdInline";
import { sanitizeHtml } from "./sanitize";

/*
 * >>> WHY this picker exists (the "formatting not working" bug): entries in the AI log
 * and memory arrive as EITHER already-rich HTML — the RichEditor's output, and phd_log
 * calls that pass HTML — OR markdown, which is what an LLM naturally types into a text
 * tool. `renderMarkdown` ESCAPES `<…>`, so an HTML entry pushed through it renders its
 * literal `<p>`/`<strong>` tags instead of formatting them. The MCP `phd_log` contract
 * even promises "rich text / markdown", so a reader of the log MUST accept both.
 *
 * The signal is simple and stable: rich-text/HTML starts with a block or inline HTML
 * tag; markdown does not. Either way the output is sanitised, so neither path can inject.
 * Use this — not renderMarkdown — anywhere the author might have written HTML.
 */
const HTML_START = /^\s*<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|strong|em|code|a|br|img|span)[\s>/]/i;
export const isHtml = (src: string): boolean => HTML_START.test(src);
export function renderRich(src: string): string {
  if (!src) return "";
  return isHtml(src) ? sanitizeHtml(src) : renderMarkdown(src);
}

/**
 * The same text for the rich-text editor (RichEditor.tsx), which knows HTML only and two sizes of heading.
 * >>> WHY: it showed what Claude had written with the signs of Markdown, in one line, and a save kept that. The
 * paragraphs and lists of a card were gone (#card1660).
 * >>> RULE: read by the page's own reader, so a person edits what they saw.
 */
export function editorHtml(src: string): string {
  return (!src || isHtml(src) ? src : renderMarkdown(src)).replace(/<(\/?)h([1-6])(?=[\s>])/gi, (_m, end: string, size: string) => `<${end}h${+size < 3 ? 2 : 3}`);
}

/**
 * Dependency-free Markdown → HTML for rendered content (docs, memory, log, card
 * bodies). A pragmatic CommonMark subset that reads well: headings (h1–h6),
 * bold/italic/inline-code, links, fenced code, blockquotes, lists, checklists, horizontal
 * rules, and GitHub-style TABLES. The result is run through the shared sanitizer,
 * so untrusted markdown can never inject anything.
 *
 * >>> WHY table support matters: our own docs (endpoints, READMEs) are full of
 * pipe tables; without this they rendered as literal `| a | b |` text. Table
 * detection needs one-line lookahead, so this iterates by index.
 */
export function renderMarkdown(md: string, links?: RelativeLinks): string {
  if (!md) return "";
  const rules = links ? [...RULES, relativeRule(links)] : RULES;
  return sanitizeHtml(blocks(md.replace(/\r\n?/g, "\n").split("\n"), 0, false, (t) => inlineMarkdown(t, rules)));
}

/** What to do with a link that is no web address, such as "../returns/refund.md". Without this it stays as typed. */
export interface RelativeLinks {
  /** The address that opens the page a link leads to, or null when the reader has no such page. */
  address: (target: string) => string | null;
  /** Show the words of a link that leads nowhere, without its path. */
  wordsOnly?: boolean;
}

/*
  >>> RESTRICTION: only http(s) or a SITE-RELATIVE path is accepted, so a doc can embed an app-served
  icon (/api/gcp-icons/…) or a normal image, but never a javascript:/data: URL. Icons are sized by CSS
  on their src, not a class — the sanitizer strips class from <img> and must keep doing so.
  The length limit keeps a page of unfinished links from being read again for each of them.
*/
const TARGET = "\\((https?:\\/\\/[^\\s)]{1,2000}|\\/[^\\s)]{0,2000})\\)";
const RULES: InlineRule[] = [
  // Pictures BEFORE links: ![alt](src) would otherwise match the link rule.
  { find: new RegExp(`!\\[([^\\[\\]]*)\\]${TARGET}`, "g"), html: ({ plain, target }) => `<img src="${target}" alt="${plain}">` },
  { find: new RegExp(`\\[([^\\[\\]]+)\\]${TARGET}`, "g"), html: ({ label, target }) => `<a href="${target}">${label}</a>` },
];
/** After the rules above, which read "https://…" and "/…". "mailto:" and other schemes stay as typed. */
const relativeRule = (links: RelativeLinks): InlineRule => ({
  // A file name can hold a pair of round brackets: "Guide%20(1).md".
  find: /(?<!!)\[([^\[\]]+)\]\((?!\/|[a-z][a-z0-9+.-]*:)((?:[^\s()]|\([^\s()]{0,2000}\)){1,2000})\)/gi,
  html: ({ label, target }) => {
    const address = links.address(unescapeHtml(target));
    if (address !== null) return `<a href="${escapeHtml(address).replace(/"/g, "&quot;")}">${label}</a>`;
    return links.wordsOnly ? label : `[${label}](${target})`;
  },
});
type Inline = (text: string) => string;

/** Lists and quotes inside each other, down to this depth. Deeper lines are read as text, so no page can exhaust the browser. */
const MAX_DEPTH = 8;
// `(?!\s)` here and in the heading: the gap is taken whole, and not tried again for each space of it (#card1565).
const ITEM = /^(\s*)(\d{1,9}[.)]|[-*+])(\s+)(?!\s)(.*)$/;
const BOX = /^\[([ xX])\]\s+(?=\S)/;
const QUOTE = /^ {0,3}> ?/;
const FENCE = /^ {0,3}(`{3,})[^`]*$/;
const RULE_LINE = /^\s*([-*_])(\s*\1){2,}\s*$/; // --- *** ___
/** The number a line starts with as a list item, or null. */
function numberOf(line: string): number | null {
  const marker = ITEM.exec(line)?.[2] ?? "";
  return /\d/.test(marker) ? parseInt(marker, 10) : null;
}
/** How far a line is indented, in columns. A tab counts as four. */
function indentOf(line: string): number {
  let columns = 0;
  for (const c of line) { if (c === " ") columns++; else if (c === "\t") columns += 4; else break; }
  return columns;
}
/** The line with up to `columns` of its indent taken off. */
function dedent(line: string, columns: number): string {
  let at = 0;
  for (let taken = 0; taken < columns && /[ \t]/.test(line.charAt(at)); at++) taken += line[at] === "\t" ? 4 : 1;
  return line.slice(at);
}
/** A table row's cells. "\\|" is a bar inside a cell, also inside code. */
const cells = (row: string): string[] => row.replace(/^\s*\|/, "").replace(/(?<!\\)\|\s*$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
const isTableSep = (l: string): boolean => /^[\s:|-]+$/.test(l) && l.includes("-");

/**
 * A run of lines as HTML. `tight`: a paragraph is plain text, as in a list item that is one sentence.
 * `step`: the number that would continue the numbered list before these lines.
 */
function blocks(lines: string[], depth: number, tight: boolean, inline: Inline, step = 1): string {
  const out: string[] = [];
  const inside = (body: string[], next = 1): string => blocks(body, depth + 1, !body.some((l) => !l.trim()), inline, next);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;

    // fenced code
    const fence = FENCE.exec(raw);
    if (fence) {
      const buf: string[] = [], indent = indentOf(raw);
      const ends = (l: string): boolean => /^ {0,3}`{3,}\s*$/.test(l) && l.trim().length >= fence[1].length;
      i++;
      while (i < lines.length && !ends(lines[i])) buf.push(dedent(lines[i++], indent));
      out.push(`<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }

    // table: a pipe row whose NEXT line is a --- separator
    if (/^\s*\|.*\|\s*$/.test(raw) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(raw);
      i += 2; // skip header + separator
      const body: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { body.push(cells(lines[i])); i++; }
      i--; // for-loop will ++ back
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>` +
        `<tbody>${body.map((r) => `<tr>${head.map((_, ci) => `<td>${inline(r[ci] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`,
      );
      continue;
    }

    const h = /^(#{1,6})\s+(?!\s)(.*)$/.exec(raw);
    if (h) { const lvl = h[1].length; out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`); continue; }
    if (RULE_LINE.test(raw)) { out.push("<hr>"); continue; }

    if (depth < MAX_DEPTH && QUOTE.test(raw)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ""));
      i--;
      out.push(`<blockquote>${inside(body)}</blockquote>`);
      continue;
    }

    if (depth < MAX_DEPTH && ITEM.test(raw)) {
      const { items, last, next } = readList(lines, i);
      const first = numberOf(raw), tag = first === null ? "ul" : "ol";
      // >>> A checklist is drawn as the rich-text editor makes one, so there its boxes can be ticked. That editor knows no
      // list of both kinds: a box among plain items stays as typed.
      if (first === null && items.every((body) => BOX.test(body[0]))) out.push('<ul data-type="taskList">', ...items.map(([top, ...more]) => {
        const done = BOX.exec(top)![1] !== " ";
        return `<li data-type="taskItem" data-checked="${done}"><label><input type="checkbox"${done ? " checked" : ""}></label><div>${inside([top.replace(BOX, ""), ...more])}</div></li>`;
      }), "</ul>");
      else out.push(first === null || first === 1 ? `<${tag}>` : `<ol start="${first}">`, ...items.map((body, n) => `<li>${inside(body, first === null ? 1 : first + n + 1)}</li>`), `</${tag}>`);
      if (last !== null) step = last + 1;
      i = next - 1;
      continue;
    }

    // >>> A PARAGRAPH is a RUN of consecutive lines, not one line each. Markdown treats a
    // single newline as a soft wrap — emitting a <p> per line broke every hard-wrapped
    // document mid-sentence (the prompt templates and product notes read as fragments).
    // Consume the run up to the next blank line or block construct.
    const para = [raw.trim()];
    while (i + 1 < lines.length) {
      const peek = lines[i + 1];
      if (!peek.trim()) break;                                   // blank → paragraph ends
      if (/^(#{1,6}\s|\s*>\s?|\s*```|\s*[-*+]\s|---\s*$|\s*\|)/.test(peek)) break; // a new block
      // >>> WHY not any number: a wrapped sentence can continue with "365. It also…". A list begins with 1, and
      // the next step of the list before this paragraph can follow a picture or a line of text.
      const number = numberOf(peek);
      if (number === 1 || number === step) break;
      para.push(peek.trim());
      i++;
    }
    const text = inline(para.join(" "));
    out.push(tight ? text : `<p>${text}</p>`);
  }
  return out.join("\n");
}

/**
 * The items of the list that starts at `lines[start]`, each as its own lines with the indent taken off, the
 * number of the last one, and the line after the list.
 *
 * >>> WHY an item is read as lines and not as one sentence: it can hold a quote, a second paragraph, a
 * command or a list of its own, and each of those is read by `blocks` again. A blank line does not end
 * the list when the next line is indented or is the next item: numbered steps with a line between them
 * would all read "1.".
 */
function readList(lines: string[], start: number): { items: string[][]; last: number | null; next: number } {
  const kind = (marker: string): string => (/\d/.test(marker) ? "number" : "bullet");
  const first = ITEM.exec(lines[start])!;
  const items: string[][] = [];
  let i = start, last: number | null = null;
  for (;;) {
    const m = i < lines.length ? ITEM.exec(lines[i]) : null;
    if (!m || kind(m[2]) !== kind(first[2]) || indentOf(lines[i]) > indentOf(lines[start]) + 1 || RULE_LINE.test(lines[i])) break;
    last = numberOf(lines[i]);
    const own = indentOf(lines[i]), body: string[] = [];
    let end = ++i;
    for (; end < lines.length; end++) {
      const line = lines[end];
      if (!line.trim()) { body.push(""); continue; }
      const indent = indentOf(line), nested = ITEM.test(line);
      if (indent < own + (nested ? 2 : 1)) break;
      body.push(line);
      i = end + 1;
    }
    // Blank lines at the end belong to what comes next.
    body.length = i - (end - body.length);
    const cut = Math.min(own + m[2].length + m[3].length, ...body.filter(Boolean).map(indentOf));
    items.push([m[4], ...body.map((l) => dedent(l, cut))]);
    // The next item can follow after blank lines.
    let ahead = i;
    while (ahead < lines.length && !lines[ahead].trim()) ahead++;
    if (ahead < lines.length && ITEM.test(lines[ahead])) i = ahead;
  }
  return { items, last, next: i };
}
