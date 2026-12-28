/**
 * Minimal allowlist HTML sanitizer for rich-text bodies.
 *
 * >>> RESTRICTION: task/issue bodies are stored then rendered with
 * dangerouslySetInnerHTML, and the API is reachable by external callers (MCP,
 * CLI, other origins), so a body can contain ANY HTML. This scrubs it to a safe
 * subset before storage, and `renderRich` does it again before it is shown:
 * disallowed tags are dropped (text kept), all attributes
 * are stripped except a validated href on <a>, and script/style blocks are
 * removed with their content. A DOM-based library (DOMPurify) can replace this
 * later; the allowlist stays the contract.
 */

import { replaceElements, stripTags } from "./longText";
import { unescapeHtml } from "./mdInline";
import { cut } from "./search/text";

/**
 * Which of the two kinds a text is: HTML, as the rich-text editor writes it, or Markdown, as Claude does.
 * >>> RULE: the one sign for all who store, show, search or hand on such a text. markdown.ts says why there are two.
 * >>> RULE: whatever the editor can put first belongs here. A text that began with `<hr>` was shown with its tags.
 */
const HTML_START = /^\s*<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|hr|strong|em|code|a|br|img|span)[\s>/]/i;
export const isHtml = (src: string): boolean => HTML_START.test(src);

/**
 * A text as it is stored: HTML without what is not allowed, Markdown as it was typed.
 * >>> WHY: `<ref>` in Markdown is a word. Cleaned as HTML, "run `git clone <url>`" lost its address, and a card with
 * `<style>` and `</style>` lost all steps between them, for good (#card1660).
 * >>> RESTRICTION: Markdown is stored with every tag in it. Show it only through `renderRich` or `editorHtml`.
 * >>> RULE: what is no text becomes no text, as `sanitizeHtml` does it. A list sent as `body` was stored, and its board did not open.
 */
export const cleanText = (text: unknown): string => (typeof text !== "string" ? "" : isHtml(text) ? sanitizeHtml(text) : text);

/**
 * The words of a stored text, for Claude or for one line: HTML as it reads on the page, Markdown as it was typed.
 * >>> WHY `&lt;` is read: a person saves Claude's card in the editor, and "clone <url>" is "clone &lt;url&gt;" from then on.
 * `between`: what stands for a tag. A space, so that two paragraphs do not become one word.
 */
export const textWords = (text: string, between = " "): string => (isHtml(text) ? unescapeHtml(stripTags(text, between).replaceAll("&nbsp;", " ")) : text);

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

/** A card's description, or a note on a card, as it is stored. A route refuses one that is too long (`longCardText` in api.ts). */
export const cardText = (text: unknown): string => cleanText(text);

export function sanitizeHtml(html: unknown): string {
  if (typeof html !== "string" || !html) return "";
  // 1) remove dangerous elements together with their content
  const s = replaceElements(html, /<(script|style|iframe|object|embed|noscript|template)/gi, () => "");
  // 2) rewrite every remaining tag through the allowlist, dropping attributes. Behind the last ">" there is no tag:
  //    read as well, that part costs the square of its length (#card1565).
  const end = s.lastIndexOf(">") + 1;
  return s.slice(0, end).replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (m, tag: string, attrs: string) => {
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
      const alt = cut((altM?.[2] ?? altM?.[3] ?? "").replace(/[<>"]/g, ""), 200);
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
    // The number a list starts with: "3." after a picture must not read "1.".
    const start = t === "ol" && /\bstart\s*=\s*"(\d{1,9})"/i.exec(attrs); if (start) keep.push(`start="${start[1]}"`);
    if (SIZED.has(t)) {
      const cw = /colwidth\s*=\s*"(\d{1,4}(?:,\d{1,4})*)"/i.exec(attrs); if (cw) keep.push(`colwidth="${cw[1]}"`);
      const cs = /colspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (cs && cs[1] !== "1") keep.push(`colspan="${cs[1]}"`);
      const rs = /rowspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (rs && rs[1] !== "1") keep.push(`rowspan="${rs[1]}"`);
      const w = /\bwidth\s*=\s*"(\d{1,4})"/i.exec(attrs); if (w) keep.push(`width="${w[1]}"`);
      const sp = /\bspan\s*=\s*"(\d{1,3})"/i.exec(attrs); if (sp) keep.push(`span="${sp[1]}"`);
    }
    return `<${t}${keep.length ? " " + keep.join(" ") : ""}>`;
  }) + s.slice(end);
}

/** The largest SVG an upload path scrubs and stores. An icon or a logo is a few KB. */
export const MAX_SVG_BYTES = 2 * 1024 * 1024;
/** The sentence every upload path answers (413) when an SVG is over MAX_SVG_BYTES. */
export const SVG_TOO_LARGE = "An SVG file can be at most 2 MB. Make the file smaller, or save it as a PNG and upload that.";

/** Dropped together with everything inside them: script, embedded HTML and plug-ins, style sheets. */
const SVG_DROP_WITH_CONTENT = new Set(["script", "handler", "foreignobject", "iframe", "object", "embed", "style"]);
/** Dropped as tags only: `<use>` pulls in another document; the rest only mean something to an HTML parser. */
const SVG_DROP_TAG = new Set(["use", "meta", "link", "base"]);
/** The closing tag of each dropped container, under any namespace prefix. Searched forward only. */
const SVG_CLOSE = new Map([...SVG_DROP_WITH_CONTENT].map((n) => [n, new RegExp(`</(?:[\\w.-]+:)?${n}\\s*>`, "gi")]));
const SVG_NAME = /[A-Za-z_][\w.:-]*/y;
const SVG_UNQUOTED = /[^\s"'=<>`]+/y;
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const SVG_ESCAPE: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const escapeSvgText = (t: string) => t.replace(/[&<>]/g, (c) => SVG_ESCAPE[c]);
/** An attribute value as it is written between double quotes. */
const quoteSvgAttr = (v: string) => v.replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** How many bytes a string takes once stored as UTF-8. No Buffer: this module is also bundled for the browser. */
function utf8Bytes(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) { n += 1; continue; }
    // A surrogate pair is two code units and four bytes; anything else here is three bytes (a lone surrogate is written as U+FFFD).
    if (c >= 0xd800 && c <= 0xdbff && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 2; i++; continue; }
    n += 2;
  }
  return n;
}

/**
 * A DOCTYPE's plain-string entities, e.g. Illustrator's `<!ENTITY ns_svg "http://www.w3.org/2000/svg">`.
 * >>> WHY: Illustrator's "Save As SVG" declares its namespaces this way and writes
 * `xmlns="&ns_svg;"`. The DOCTYPE is always dropped (below), so without these the references are
 * undefined and the file does not render at all.
 * >>> RESTRICTION: only a literal value with no `<`, `&` or `%` is kept: it can only ever be plain
 * text, never markup, another reference or a parameter entity. Every other entity (markup,
 * external, parameter) is left undefined, so a file that relies on one still fails closed.
 */
const SVG_ENTITY_DECL = /<!ENTITY\s+([A-Za-z_][\w.:-]*)\s+(?:"([^"]*)"|'([^']*)')\s*>/g;
const SVG_ENTITY_REF = /&([A-Za-z_][\w.:-]*);/g;
/** XML's own five; a DOCTYPE may not give them another meaning. */
const XML_PREDEFINED = new Set(["lt", "gt", "amp", "quot", "apos"]);

/** A kept entity: its value, the value as written in text, and the bytes one reference writes in text and in an attribute. */
interface SvgEntity { value: string; text: string; textBytes: number; attrBytes: number }

function svgEntities(subset: string, into: Map<string, SvgEntity>): void {
  for (const m of subset.matchAll(SVG_ENTITY_DECL)) {
    const value = m[2] ?? m[3] ?? "";
    // The first declaration of a name is the one XML uses.
    if (/[<&%]/.test(value) || XML_PREDEFINED.has(m[1]) || into.has(m[1])) continue;
    const text = escapeSvgText(value);
    into.set(m[1], { value, text, textBytes: utf8Bytes(text), attrBytes: utf8Bytes(quoteSvgAttr(value)) });
  }
}

/**
 * Replace each reference to a kept entity with its value. Unknown references stay as they are.
 * >>> RESTRICTION: a whole file's expansion may write at most MAX_SVG_BYTES bytes, so a long
 * value referenced many times cannot turn a small upload into a huge stored file; past the cap,
 * references stay undefined. Each reference is charged what it WRITES: the UTF-8 bytes after
 * escaping (a `"` in an attribute is 6 bytes, `&quot;`; a `>` in text is 4, `&gt;`), not its
 * character count, or a value of quotes would write six times the cap.
 */
function expandSvgEntities(s: string, ents: Map<string, SvgEntity>, budget: { left: number }, inAttr: boolean): string {
  if (!ents.size || !s.includes("&")) return s;
  return s.replace(SVG_ENTITY_REF, (ref, name: string) => {
    const e = ents.get(name);
    if (e === undefined) return ref;
    const cost = inAttr ? e.attrBytes : e.textBytes;
    if (cost > budget.left) return ref;
    budget.left -= cost;
    // An attribute value is returned raw: it is checked as it reads, then written with quoteSvgAttr.
    return inAttr ? e.value : e.text;
  });
}

/** An attribute value as a URL parser would read it: character references decoded, whitespace and controls gone. */
function svgValueForCheck(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?|&#(\d+);?|&(colon|tab|newline);/gi, (_m, hex?: string, dec?: string, named?: string) => {
      if (named) return named.toLowerCase() === "colon" ? ":" : "";
      const cp = hex ? parseInt(hex, 16) : Number(dec);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/g, "")
    .toLowerCase();
}

function keepSvgAttr(name: string, value: string): boolean {
  const local = name.slice(name.lastIndexOf(":") + 1).toLowerCase();
  if (local.startsWith("on") || name.toLowerCase() === "xml:base") return false;          // event handlers; a base for relative links
  const v = svgValueForCheck(value);
  if (/(?:java|vb|live)script:/.test(v)) return false;                                     // href, xlink:href, and <set>/<animate> to=/values=
  if (local === "attributename" && /^(?:[\w.-]+:)?on/.test(v)) return false;               // animating an event handler
  return true;
}

type SvgTag =
  | { kind: "tag"; name: string; closing: boolean; selfClosing: boolean; attrs: Array<[string, string]>; end: number }
  | { kind: "bad"; at: number }
  | { kind: "eof" };

/** Read one tag starting at the `<` at `lt`, without ever looking back. */
function readSvgTag(svg: string, lt: number): SvgTag {
  const n = svg.length;
  let p = lt + 1;
  const closing = svg.charCodeAt(p) === 47;
  if (closing) p++;
  SVG_NAME.lastIndex = p;
  const nm = SVG_NAME.exec(svg);
  if (!nm) return { kind: "bad", at: p };
  const name = nm[0];
  p += name.length;
  const attrs: Array<[string, string]> = [];
  for (;;) {
    while (p < n && isSpace(svg.charCodeAt(p))) p++;
    if (p >= n) return { kind: "eof" };
    const c = svg[p];
    if (c === ">") return { kind: "tag", name, closing, selfClosing: false, attrs, end: p + 1 };
    if (c === "/") {
      if (svg[p + 1] === ">") return { kind: "tag", name, closing, selfClosing: true, attrs, end: p + 2 };
      return p + 1 >= n ? { kind: "eof" } : { kind: "bad", at: p };
    }
    if (closing) return { kind: "bad", at: p };
    SVG_NAME.lastIndex = p;
    const an = SVG_NAME.exec(svg);
    if (!an) return { kind: "bad", at: p };
    p += an[0].length;
    let q = p;
    while (q < n && isSpace(svg.charCodeAt(q))) q++;
    if (svg[q] !== "=") { attrs.push([an[0], ""]); continue; }
    q++;
    while (q < n && isSpace(svg.charCodeAt(q))) q++;
    if (q >= n) return { kind: "eof" };
    const quote = svg[q];
    if (quote === '"' || quote === "'") {
      const e = svg.indexOf(quote, q + 1);
      if (e < 0) return { kind: "eof" };
      attrs.push([an[0], svg.slice(q + 1, e)]);
      p = e + 1;
    } else {
      SVG_UNQUOTED.lastIndex = q;
      const uv = SVG_UNQUOTED.exec(svg);
      if (!uv) return { kind: "bad", at: q };
      attrs.push([an[0], uv[0]]);
      p = q + uv[0].length;
    }
  }
}

/**
 * Sanitize an uploaded **SVG** before it is stored + served.
 * >>> RESTRICTION: an SVG is active content — it can carry `<script>`, event
 * handlers, and `<foreignObject>` (arbitrary HTML). Strip all of those here, AND
 * serve the file with a sandbox CSP (see lib/contentType), never inline it into
 * the page DOM. Defense in depth: scrub + sandbox.
 *
 * >>> WHY a one-pass tokenizer and not regexes: the regex version paired every opening tag with
 * its closing tag, so each unclosed `<script ` rescanned the rest of the file (100 KB took over a
 * second, one 10 MB upload blocked the server for hours). Deleting matches from the text also let
 * the pieces around a deletion join into a new tag (`<scr<script>ipt>` came out as `<script>`).
 * Here the output is BUILT from what was read: text never contains a `<` (a stray one is written
 * as `&lt;`), every kept tag is re-written from its name and its checked attributes, and the input
 * is read forward once, so a file costs time in proportion to its size.
 * >>> RULES:
 *  - dropped with their content: script, handler, foreignObject, iframe, object, embed, style
 *    (any case, any namespace prefix). One that is never closed drops the rest of the file — in
 *    XML everything after it is its content.
 *  - dropped as tags: use, meta, link, base; and every comment, processing instruction and
 *    DOCTYPE (an internal ENTITY can expand into markup the scrub never saw). A DOCTYPE's
 *    plain-string entities (no `<`, `&` or `%` in the value) are expanded in text and attribute
 *    values first, and attributes are checked on the expanded value; any other entity reference
 *    is left undefined, so a file that relies on one does not render. Expansion writes at most
 *    MAX_SVG_BYTES bytes per file; references past that stay undefined too.
 *  - dropped attributes: on* (any namespace), xml:base, any value that reads as a javascript:,
 *    vbscript: or livescript: URL once character references and whitespace are taken out
 *    (this covers `<set to=…>` and `<animate values=…>`), and an attributeName that animates an
 *    event handler.
 *  - CDATA becomes escaped text; a tag that never ends drops the rest of the file.
 */
export function sanitizeSvg(svg: string): string {
  if (typeof svg !== "string") return "";
  const n = svg.length;
  let out = "";
  let i = 0;
  const ents = new Map<string, SvgEntity>();
  const budget = { left: MAX_SVG_BYTES };
  // In text the value is escaped (a `>` could close `]]>`); in an attribute it is checked, then written quoted and escaped.
  const text = (t: string) => expandSvgEntities(t, ents, budget, false);
  const attr = (v: string) => expandSvgEntities(v, ents, budget, true);
  while (i < n) {
    const lt = svg.indexOf("<", i);
    if (lt < 0) { out += text(svg.slice(i)); break; }
    out += text(svg.slice(i, lt));
    if (svg.startsWith("<!--", lt)) {
      const e = svg.indexOf("-->", lt + 4);
      if (e < 0) break;
      i = e + 3;
      continue;
    }
    if (svg.startsWith("<![CDATA[", lt)) {
      const e = svg.indexOf("]]>", lt + 9);
      if (e < 0) break;
      out += escapeSvgText(svg.slice(lt + 9, e));
      i = e + 3;
      continue;
    }
    if (svg.startsWith("<?", lt)) {
      const e = svg.indexOf("?>", lt + 2);
      if (e < 0) break;
      i = e + 2;
      continue;
    }
    if (svg.startsWith("<!", lt)) {
      const gt = svg.indexOf(">", lt);
      if (gt < 0) break;
      // A DOCTYPE's internal subset `[ … ]` may hold `>`; look for its `[` only inside this declaration.
      const open = svg.slice(lt, gt).indexOf("[");
      const close = open < 0 ? gt : svg.indexOf("]", lt + open);
      const e = open < 0 ? gt : close < 0 ? -1 : svg.indexOf(">", close);
      if (e < 0) break;
      if (open >= 0 && svg.startsWith("<!DOCTYPE", lt)) svgEntities(svg.slice(lt + open + 1, close), ents);
      i = e + 1;
      continue;
    }
    if (!/[A-Za-z_/]/.test(svg[lt + 1] ?? "")) { out += "&lt;"; i = lt + 1; continue; }   // a stray `<`: no tag starts here
    const t = readSvgTag(svg, lt);
    if (t.kind === "eof") break;
    if (t.kind === "bad") { out += escapeSvgText(svg.slice(lt, t.at)); i = t.at; continue; }
    i = t.end;
    const local = t.name.slice(t.name.lastIndexOf(":") + 1).toLowerCase();
    if (SVG_DROP_WITH_CONTENT.has(local)) {
      if (t.closing || t.selfClosing) continue;
      const re = SVG_CLOSE.get(local)!;
      re.lastIndex = t.end;
      const c = re.exec(svg);
      if (!c) break;
      i = c.index + c[0].length;
      continue;
    }
    if (SVG_DROP_TAG.has(local)) continue;
    if (t.closing) { out += `</${t.name}>`; continue; }
    let tag = `<${t.name}`;
    for (const [k, raw] of t.attrs) {
      const v = attr(raw);
      if (keepSvgAttr(k, v)) tag += ` ${k}="${quoteSvgAttr(v)}"`;
    }
    out += tag + (t.selfClosing ? "/>" : ">");
  }
  return out;
}
