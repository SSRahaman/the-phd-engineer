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
  "p", "br", "strong", "b", "em", "i", "u", "s", "strike", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "code", "pre", "blockquote", "a", "hr", "span", "mark",
  // GitHub-style tables (rendered from markdown pipe tables) + the column sizing a resized
  // document table carries — without colgroup/col every resize snapped back on save.
  "table", "thead", "tbody", "tr", "th", "td", "colgroup", "col",
  // task-list (checklist) subset — see the input special-case below
  "label", "div", "input",
  // pasted/dropped images — validated src only (see the special-case below)
  "img",
]);

/** Elements that may carry the strict style subset below (text-level formatting only). */
const STYLED = new Set(["span", "mark", "p", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "li"]);
/** Elements whose numeric table geometry (column width, merged cells) is kept. */
const SIZED = new Set(["td", "th", "col", "colgroup"]);
/** A colour literal we are willing to echo back: hex, rgb()/rgba(), or a plain colour word. */
const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/;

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
    /*
      >>> A STRICT style subset — document formatting (text colour, highlight, alignment) would
      otherwise be destroyed on save. The value is never passed through: each declaration is
      re-BUILT from a validated property + a validated literal, so `url(...)`, `expression(...)`,
      escapes and positioning can't survive. Only these three properties, only on text elements.
    */
    if (STYLED.has(t)) {
      const styleM = /style\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
      const raw = styleM?.[2] ?? styleM?.[3] ?? "";
      const decls: string[] = [];
      for (const part of raw.split(";")) {
        const [propRaw, ...rest] = part.split(":");
        const prop = (propRaw ?? "").trim().toLowerCase();
        const val = rest.join(":").trim().toLowerCase();
        if (!prop || !val) continue;
        if ((prop === "color" || prop === "background-color") && COLOR_RE.test(val)) decls.push(`${prop}: ${val}`);
        else if (prop === "text-align" && /^(left|center|right|justify)$/.test(val)) decls.push(`text-align: ${val}`);
      }
      if (decls.length) keep.push(`style="${decls.join("; ")}"`);
      const dcol = /data-color\s*=\s*"([#0-9a-zA-Z(),.\s%-]{1,40})"/i.exec(attrs);
      if (dcol && COLOR_RE.test(dcol[1].trim().toLowerCase())) keep.push(`data-color="${dcol[1].trim()}"`);
    }
    /*
      >>> TABLE GEOMETRY is content, not decoration: a resized column, a merged cell. These are
      pure numbers, rebuilt from validated digits exactly like everything else above — so keeping
      them opens nothing, while dropping them silently undid the author's every table edit on save.
    */
    if (SIZED.has(t)) {
      const cw = /colwidth\s*=\s*"(\d{1,4}(?:,\d{1,4})*)"/i.exec(attrs); if (cw) keep.push(`colwidth="${cw[1]}"`);
      const cs = /colspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (cs && cs[1] !== "1") keep.push(`colspan="${cs[1]}"`);
      const rs = /rowspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (rs && rs[1] !== "1") keep.push(`rowspan="${rs[1]}"`);
      const w = /\bwidth\s*=\s*"(\d{1,4})"/i.exec(attrs); if (w) keep.push(`width="${w[1]}"`);
      const sp = /\bspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (sp) keep.push(`span="${sp[1]}"`);
    }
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
  // An optional namespace prefix: in an XML document `<svg:script>` IS a script element.
  let s = svg.replace(/<((?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|style))\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<\/?(?:[\w.-]+:)?(script|foreignObject|iframe|object|embed|style|use)\b[^>]*\/?>/gi, "");
  s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");                 // on* handlers
  s = s.replace(/(href|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]*)/gi, ""); // js: urls
  return s;
}
