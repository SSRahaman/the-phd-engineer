import { sanitizeHtml } from "./sanitize";

/**
 * Tiny, dependency-free Markdown → HTML for project memory ("sophisticated
 * format" when the AI pushes an MD note). Handles headings, bold/italic/code,
 * fenced code, blockquotes, lists, links, and paragraphs — then runs the result
 * through the shared sanitizer, so untrusted MD can't inject anything.
 * Not a full CommonMark engine; a pragmatic subset that reads well.
 */
export function renderMarkdown(md: string): string {
  if (!md) return "";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false, codeBuf: string[] = [], listType: "ul" | "ol" | null = null;

  const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null; } };
  const inline = (t: string) =>
    esc(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');

  for (const raw of lines) {
    if (/^```/.test(raw)) {
      if (inCode) { out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`); codeBuf = []; inCode = false; }
      else { closeList(); inCode = true; }
      continue;
    }
    if (inCode) { codeBuf.push(raw); continue; }

    const h = /^(#{1,3})\s+(.*)$/.exec(raw);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^>\s?/.test(raw)) { closeList(); out.push(`<blockquote>${inline(raw.replace(/^>\s?/, ""))}</blockquote>`); continue; }
    const ol = /^\d+\.\s+(.*)$/.exec(raw), ul = /^[-*]\s+(.*)$/.exec(raw);
    if (ol || ul) {
      const want = ol ? "ol" : "ul";
      if (listType !== want) { closeList(); out.push(`<${want}>`); listType = want; }
      out.push(`<li>${inline((ol || ul)![1])}</li>`);
      continue;
    }
    if (!raw.trim()) { closeList(); continue; }
    closeList(); out.push(`<p>${inline(raw)}</p>`);
  }
  if (inCode) out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
  closeList();
  return sanitizeHtml(out.join("\n"));
}
