/**
 * Markdown → HTML for the DOC editor's paste handler.
 *
 * >>> WHY here (client-safe, no deps): pasting a markdown file into a doc-format note must land as
 * PROPERLY FORMATTED rich text, not raw `#` and `*` characters. This converts the constructs a
 * pasted .md actually contains — headings, bold/italic/code, links, lists, quotes, fenced code,
 * tables, rules — into the same HTML the editor already understands.
 */

const inline = (s: string): string =>
  s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<a href="$2">$1</a>');

/** True when the pasted text looks like markdown worth converting (not just a plain sentence). */
export function looksLikeMarkdown(text: string): boolean {
  return /^#{1,6}\s|\n#{1,6}\s|^\s*[-*+]\s|\n\s*[-*+]\s|^\s*\d+\.\s|```|^\s*>\s|\|.*\|.*\n\s*\|?\s*:?-{2,}/m.test(text);
}

export function markdownToHtml(md: string): string {
  const out: string[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  const flushList = (buf: string[], ordered: boolean) => {
    if (!buf.length) return;
    out.push(`<${ordered ? "ol" : "ul"}>${buf.map((li) => `<li>${inline(li)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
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
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:-]*-{2,}[\s:|-]*$/.test(lines[i + 1])) {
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
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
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
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const buf: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/).test(lines[i])) {
        buf.push(lines[i++].replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/, "").replace(/^\[([ xX])\]\s*/, (_m, c) => (c === " " ? "☐ " : "☑ ")));
      }
      flushList(buf, ordered);
      continue;
    }
    // blank
    if (!line.trim()) { i++; continue; }
    // paragraph (join until a blank line)
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*[-*+]\s|\s*\d+\.\s|\s*>|\s*```)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("");
}
