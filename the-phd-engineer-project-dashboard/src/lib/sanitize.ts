/**
 * Minimal allowlist HTML sanitizer for rich-text bodies.
 *
 * >>> RESTRICTION: task/issue bodies are stored then rendered with
 * dangerouslySetInnerHTML, and the API is reachable by external callers (MCP,
 * CLI, other origins), so a body can contain ANY HTML. This scrubs it to a safe
 * subset before storage: disallowed tags are dropped (text kept), all attributes
 * are stripped except a validated href on <a>, and script/style blocks are
 * removed with their content. A DOM-based library (DOMPurify) can replace this
 * later; the allowlist stays the contract.
 */

const ALLOWED = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "s", "strike", "h1", "h2", "h3",
  "ul", "ol", "li", "code", "pre", "blockquote", "a", "hr", "span",
  // task-list (checklist) subset — see the input special-case below
  "label", "div", "input",
  // pasted/dropped images — validated src only (see the special-case below)
  "img",
]);

export function sanitizeHtml(html: unknown): string {
  if (typeof html !== "string" || !html) return "";
  // 1) remove dangerous elements together with their content
  let s = html.replace(/<(script|style|iframe|object|embed|noscript|template)[\s\S]*?<\/\1>/gi, "");
  // 2) rewrite every remaining tag through the allowlist, dropping attributes
  s = s.replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (m, tag: string, attrs: string) => {
    const t = tag.toLowerCase();
    if (!ALLOWED.has(t)) return "";              // disallowed tag → strip, keep inner text
    if (m.startsWith("</")) return t === "input" ? "" : `</${t}>`;
    if (t === "a") {
      const href = /href\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
      const url = (href?.[2] ?? href?.[3] ?? "").trim();
      const safe = /^(https?:|mailto:|\/)/i.test(url) ? url.replace(/"/g, "&quot;") : "";
      return safe ? `<a href="${safe}" target="_blank" rel="noreferrer">` : "<a>";
    }
    // >>> RESTRICTION: <img> keeps ONLY a validated src (+ optional plain alt).
    // Same URL policy as <a> — http(s)/relative only, so `javascript:` and
    // `data:` (a huge-payload / sniffing vector) can't ride in on a paste. A void
    // element: no closing tag, all event handlers dropped with every other attr.
    if (t === "img") {
      const srcM = /src\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
      const src = (srcM?.[2] ?? srcM?.[3] ?? "").trim();
      if (!/^(https?:|\/)/i.test(src)) return "";
      const altM = /alt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
      const alt = (altM?.[2] ?? altM?.[3] ?? "").replace(/[<>"]/g, "").slice(0, 200);
      return `<img src="${src.replace(/"/g, "&quot;")}"${alt ? ` alt="${alt}"` : ""}>`;
    }
    // >>> RESTRICTION: the ONLY <input> that survives is a DISABLED checkbox (the
    // read-only checklist tick) — no other input type, no other attributes.
    if (t === "input") {
      if (!/type\s*=\s*['"]?checkbox/i.test(attrs)) return "";
      const checked = /(^|\s)checked(\s|=|>|$)/i.test(attrs) ? " checked" : "";
      return `<input type="checkbox" disabled${checked}>`;
    }
    // Keep only inert data-type / data-checked so a task list still renders as one.
    const keep: string[] = [];
    const dt = /data-type\s*=\s*"([a-zA-Z]+)"/i.exec(attrs); if (dt) keep.push(`data-type="${dt[1]}"`);
    const dc = /data-checked\s*=\s*"(true|false)"/i.exec(attrs); if (dc) keep.push(`data-checked="${dc[1]}"`);
    return `<${t}${keep.length ? " " + keep.join(" ") : ""}>`;
  });
  return s;
}

/**
 * Sanitize an uploaded **SVG** before it is stored + served.
 * >>> RESTRICTION: an SVG is active content — it can carry `<script>`, event
 * handlers, and `<foreignObject>` (arbitrary HTML). Strip all of those here, AND
 * serve the file with a sandbox CSP (see the asset route), never inline it into
 * the page DOM. Defense in depth: scrub + sandbox.
 */
export function sanitizeSvg(svg: string): string {
  if (typeof svg !== "string") return "";
  let s = svg.replace(/<(script|foreignObject|iframe|object|embed|style)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<(script|foreignObject|iframe|object|embed|style|use)\b[^>]*\/?>/gi, "");
  s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");                 // on* handlers
  s = s.replace(/(href|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]*)/gi, ""); // js: urls
  return s;
}
