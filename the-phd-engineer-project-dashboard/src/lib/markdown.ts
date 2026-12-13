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
export function renderRich(src: string): string {
  if (!src) return "";
  return HTML_START.test(src) ? sanitizeHtml(src) : renderMarkdown(src);
}

/**
 * Dependency-free Markdown → HTML for rendered content (docs, memory, log, card
 * bodies). A pragmatic CommonMark subset that reads well: headings (h1–h6),
 * bold/italic/inline-code, links, fenced code, blockquotes, lists, horizontal
 * rules, and GitHub-style TABLES. The result is run through the shared sanitizer,
 * so untrusted markdown can never inject anything.
 *
 * >>> WHY table support matters: our own docs (endpoints, READMEs) are full of
 * pipe tables; without this they rendered as literal `| a | b |` text. Table
 * detection needs one-line lookahead, so this iterates by index.
 */
export function renderMarkdown(md: string): string {
  if (!md) return "";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let listType: "ul" | "ol" | null = null;
  const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };

  const inline = (t: string) =>
    esc(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
      // images BEFORE links (![alt](src) would otherwise match the link rule).
      // >>> RESTRICTION: only http(s) or a SITE-RELATIVE path is accepted, so a doc can
      // embed an app-served icon (/api/gcp-icons/…) or a normal image, but never a
      // javascript:/data: URL. Icons are sized by CSS on their src, not a class —
      // the sanitizer strips class from <img> and must keep doing so.
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, '<img src="$2" alt="$1">')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, '<a href="$2">$1</a>');

  const cells = (row: string) => row.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
  const isTableSep = (l: string) => /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(l) && l.includes("-");

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];

    // fenced code
    if (/^```/.test(raw)) {
      closeList();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }

    // table: a pipe row whose NEXT line is a --- separator
    if (/^\s*\|.*\|\s*$/.test(raw) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      closeList();
      const head = cells(raw);
      i += 2; // skip header + separator
      const body: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|?\s*$/.test(lines[i]) && lines[i].includes("|")) { body.push(cells(lines[i])); i++; }
      i--; // for-loop will ++ back
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>` +
        `<tbody>${body.map((r) => `<tr>${head.map((_, ci) => `<td>${inline(r[ci] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`,
      );
      continue;
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (h) { closeList(); const lvl = h[1].length; out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) { closeList(); out.push("<hr>"); continue; } // --- *** ___
    if (/^>\s?/.test(raw)) { closeList(); out.push(`<blockquote>${inline(raw.replace(/^>\s?/, ""))}</blockquote>`); continue; }
    const ol = /^\d+[.)]\s+(.*)$/.exec(raw), ul = /^[-*]\s+(.*)$/.exec(raw);
    if (ol || ul) {
      const want = ol ? "ol" : "ul";
      if (listType !== want) { closeList(); out.push(`<${want}>`); listType = want; }
      // an item's text can be hard-wrapped: fold the INDENTED continuation lines in,
      // otherwise "…and\n   where it stopped." rendered as a stray paragraph after the item
      const parts = [(ol || ul)![1]];
      while (i + 1 < lines.length) {
        const peek = lines[i + 1];
        if (!peek.trim() || !/^\s+\S/.test(peek)) break;                 // blank or unindented → item ends
        if (/^\s*(\d+[.)]|[-*])\s/.test(peek)) break;                    // a nested/next item
        parts.push(peek.trim());
        i++;
      }
      out.push(`<li>${inline(parts.join(" "))}</li>`);
      continue;
    }
    if (!raw.trim()) { closeList(); continue; }
    // >>> A PARAGRAPH is a RUN of consecutive lines, not one line each. Markdown treats a
    // single newline as a soft wrap — emitting a <p> per line broke every hard-wrapped
    // document mid-sentence (the prompt templates and product notes read as fragments).
    // Consume the run up to the next blank line or block construct.
    closeList();
    const para = [raw.trim()];
    while (i + 1 < lines.length) {
      const peek = lines[i + 1];
      if (!peek.trim()) break;                                   // blank → paragraph ends
      if (/^(#{1,6}\s|>\s?|```|\s*[-*+]\s|\s*\d+[.)]\s|---\s*$|\|)/.test(peek)) break; // a new block
      para.push(peek.trim());
      i++;
    }
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  closeList();
  return sanitizeHtml(out.join("\n"));
}
