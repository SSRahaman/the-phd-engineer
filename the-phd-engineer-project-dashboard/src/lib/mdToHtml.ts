/**
 * Markdown → HTML for the DOC editor's paste handler.
 *
 * >>> WHY here (client-safe, no deps): pasting a markdown file into a doc-format note must land as
 * PROPERLY FORMATTED rich text, not raw `#` and `*` characters. This converts the constructs a
 * pasted .md actually contains — headings, bold/italic/code, links, lists, quotes, fenced code,
 * tables, rules — into the same HTML the editor already understands.
 */

import { inlineMarkdown, type InlineRule } from "./mdInline";

const RULES: InlineRule[] = [
  { find: /!\[([^\[\]]*)\]\(([^)\s]{1,2000})(?:\s[^)]{0,500})?\)/g, html: ({ plain, target }) => `<img src="${target}" alt="${plain}">` },
  { find: /\[([^\[\]]+)\]\(([^)\s]{1,2000})(?:\s[^)]{0,500})?\)/g, html: ({ label, target }) => `<a href="${target}">${label}</a>` },
  { find: /~~([^~]+)~~/g, html: ({ label }) => `<s>${label}</s>` },
];
const inline = (s: string): string => inlineMarkdown(s, RULES);

/**
 * True when the pasted text looks like markdown worth converting (not just a plain sentence).
 *
 * >>> WHY line by line: one pattern over the whole text reads a run of empty lines again from each of them, and a log
 * with many of them froze the page it was pasted into (#card1565).
 */
export function looksLikeMarkdown(text: string): boolean {
  if (text.includes("```")) return true;
  let row = false;   // the last line with words has two bars, so this one can make it a table
  for (const line of text.split(/(?<=[\n\r\u2028\u2029])/)) {
    if (!line.trim()) continue;
    if (/^(?:#{1,6}|\s*(?:[-*+]|\d+\.|>))\s/.test(line) || (row && /^\s*(?:\|\s*)?:?--/.test(line))) return true;
    row = line.indexOf("|") !== line.lastIndexOf("|") && line.endsWith("\n");
  }
  return false;
}

export function markdownToHtml(md: string): string {
  const out: string[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  // Numbers follow the reader's rule (markdown.ts): a list keeps the number it starts with, and inside a
  // paragraph only 1 or the next step begins one. `step` is the number that continues the list before.
  let step = 1;
  const numberOf = (l: string): number | null => { const m = /^\s*(\d{1,9})\.\s/.exec(l); return m && parseInt(m[1], 10); };
  const flushList = (buf: string[], ordered: boolean, first: number | null) => {
    if (!buf.length) return;
    out.push(`<${ordered ? (first === 1 ? "ol" : `ol start="${first}"`) : "ul"}>${buf.map((li) => `<li>${inline(li)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
    buf.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i];

    // fenced code
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${body.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`);
      continue;
    }
    // table: | a | b |  /  |---|---|
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^(?=[\s:|-]*$)(?:\s*\|)?[^|]*--/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(
        `<table><tbody><tr>${head.map((h) => `<th><p>${inline(h)}</p></th>`).join("")}</tr>` +
        rows.map((r) => `<tr>${r.map((c) => `<td><p>${inline(c)}</p></td>`).join("")}</tr>`).join("") +
        `</tbody></table>`,
      );
      continue;
    }
    // heading
    const h = /^(#{1,6})\s+(?!\s)(.*)$/.exec(line);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    // horizontal rule
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { out.push("<hr>"); i++; continue; }
    // blockquote
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote><p>${inline(body.join(" "))}</p></blockquote>`);
      continue;
    }
    // lists (bullet / ordered / task)
    if (/^\s*[-*+]\s+/.test(line) || numberOf(line) !== null) {
      const first = numberOf(line), ordered = first !== null;
      const buf: string[] = [];
      while (i < lines.length && (ordered ? numberOf(lines[i]) !== null : /^\s*[-*+]\s+/.test(lines[i]))) {
        buf.push(lines[i++].replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/, "").replace(/^\[([ xX])\]\s*/, (_m, c) => (c === " " ? "☐ " : "☑ ")));
      }
      if (ordered) step = (numberOf(lines[i - 1]) ?? first) + 1;
      flushList(buf, ordered, first);
      continue;
    }
    // blank
    if (!line.trim()) { i++; continue; }
    // paragraph (join until a blank line)
    const para: string[] = [lines[i++]];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*[-*+]\s|\s*>|\s*```)/.test(lines[i]) && ![1, step].includes(numberOf(lines[i]) ?? 0)) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("");
}
