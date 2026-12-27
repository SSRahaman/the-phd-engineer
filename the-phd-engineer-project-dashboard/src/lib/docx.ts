import "server-only";
import { crc32, deflateRawSync } from "node:zlib";

/*
  Export a note as a real .docx — with NO external dependency.

  >>> WHY hand-rolled: a .docx is just a ZIP of XML parts. Node ships everything needed
  (`zlib.crc32` + `deflateRawSync`), so a small writer avoids pulling a document library into the
  app. We emit a complete OPC package: [Content_Types].xml, _rels/.rels, word/document.xml,
  word/_rels/document.xml.rels and — when the note defines them — word/header1.xml + word/footer1.xml.

  >>> The doc format maps onto Word properly: a note's TABS become sections (each starting on a new
  page with its title as a heading), its PAGES are separated by real Word page breaks, TABLES become
  <w:tbl>, and text COLOUR / HIGHLIGHT become run properties. Header and footer are document
  properties — they exist in the exported file exactly where Word expects them.
*/

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const hex = (c: string): string | null => {
  const m = /#([0-9a-f]{6})/i.exec(c) || /rgb\((\d+),\s*(\d+),\s*(\d+)\)/i.exec(c);
  if (!m) return null;
  if (m[1] && m[1].length === 6) return m[1].toUpperCase();
  return [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("").toUpperCase();
};

// ── ZIP writer ───────────────────────────────────────────────────────────────────────────────
interface Entry { name: string; data: Buffer }
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const comp = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ── HTML → WordprocessingML ──────────────────────────────────────────────────────────────────
/*
  >>> WHY a real parser and not regexes: a flat regex over raw HTML cannot tell an unknown tag from
  text. The previous pass printed `<br>`, `<a …>`, `<div>` and every table cell's `<p>` markup INTO
  the document as visible characters, dropped whatever sat between two recognised blocks, and
  flattened nested formatting to whichever tag matched first. Word documents are a tree; so is this.
*/

type TextNode = { type: "text"; text: string };
type ElNode = { type: "el"; tag: string; attrs: string; children: Node[] };
type Node = TextNode | ElNode;

/** Tags that never have a closing partner. */
const VOID = new Set(["br", "hr", "img", "input", "col", "wbr", "source", "area"]);
/** Tags that break the flow of text — everything else is inline and lives inside a paragraph. */
const BLOCK = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "hr", "table",
  "ul", "ol", "li", "div", "section", "article", "figure", "figcaption", "thead", "tbody", "tfoot", "tr"]);

/**
 * A forgiving HTML → tree parser. Unbalanced or unknown tags degrade, they never corrupt.
 *
 * >>> RULE: a tag ends at the first ">", as in the sanitizer the page went through, and behind the last ">" no tag is
 * looked for. A pattern that also read quoted values needed twice the time for each quotation mark of a tag without
 * its end: 60 of them stopped the server for good when the page was exported (#card1565).
 */
function parseHtml(html: string): Node[] {
  const root: ElNode = { type: "el", tag: "#root", attrs: "", children: [] };
  const stack: ElNode[] = [root];
  const push = (n: Node) => stack[stack.length - 1].children.push(n);
  // How many of each tag are open. Without it, every end that has no start looks through all that is open (#card1565).
  const open = new Map<string, number>();
  const count = (tag: string, by: number) => open.set(tag, (open.get(tag) ?? 0) + by);
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
  const tags = html.slice(0, html.lastIndexOf(">") + 1);
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tags))) {
    if (m.index > last) push({ type: "text", text: html.slice(last, m.index) });
    last = re.lastIndex;
    const tag = m[1].toLowerCase();
    if (m[0][1] === "/") {
      // Close the nearest matching open element; an orphan close tag is simply ignored.
      if (open.get(tag)) for (let el; el?.tag !== tag;) { el = stack.pop()!; count(el.tag, -1); }
      continue;
    }
    const el: ElNode = { type: "el", tag, attrs: m[2], children: [] };
    push(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[2])) { stack.push(el); count(tag, 1); }
  }
  if (last < html.length) push({ type: "text", text: html.slice(last) });
  return root.children;
}

const attr = (attrs: string, name: string): string =>
  new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs)?.[1] ?? "";
/* One CSS declaration out of a style attribute, as a Word hex colour. `color` must not match
   `background-color`, so the property is anchored to the start of its declaration. */
const decl = (style: string, prop: string): string | null => {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(style || "");
  return m ? hex(m[1].trim()) : null;
};

interface RunProps { b?: boolean; i?: boolean; s?: boolean; u?: boolean; code?: boolean; color?: string; shd?: string }
const rPr = (p: RunProps): string => {
  const out: string[] = [];
  if (p.b) out.push("<w:b/>");
  if (p.i) out.push("<w:i/>");
  if (p.s) out.push("<w:strike/>");
  if (p.u) out.push('<w:u w:val="single"/>');
  if (p.code) out.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
  if (p.color) out.push(`<w:color w:val="${p.color}"/>`);
  if (p.shd) out.push(`<w:shd w:val="clear" w:fill="${p.shd}"/>`);
  return out.length ? `<w:rPr>${out.join("")}</w:rPr>` : "";
};
const textRun = (text: string, p: RunProps = {}) => `<w:r>${rPr(p)}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

/**
 * Inline nodes → runs, formatting INHERITED down the tree so `<strong><em>x</em></strong>` is bold
 * *and* italic. A whitespace-only run is kept: it is the space between two formatted words.
 */
function runsFrom(nodes: Node[], base: RunProps): string {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.type === "text") {
      const text = unesc(n.text);
      if (text) out.push(textRun(text, base));
      continue;
    }
    switch (n.tag) {
      case "br": out.push("<w:r><w:br/></w:r>"); break;
      case "img": case "input": case "col": case "colgroup": break;   // nothing printable
      case "strong": case "b": out.push(runsFrom(n.children, { ...base, b: true })); break;
      case "em": case "i": out.push(runsFrom(n.children, { ...base, i: true })); break;
      case "s": case "del": case "strike": out.push(runsFrom(n.children, { ...base, s: true })); break;
      case "u": out.push(runsFrom(n.children, { ...base, u: true })); break;
      case "code": case "kbd": case "samp": out.push(runsFrom(n.children, { ...base, code: true })); break;
      case "mark": {
        const c = hex(attr(n.attrs, "data-color")) || decl(attr(n.attrs, "style"), "background-color") || "FDE68A";
        out.push(runsFrom(n.children, { ...base, shd: c }));
        break;
      }
      default: {
        // span / a / anything else: adopt its colour if it declares one, then keep walking.
        const style = attr(n.attrs, "style");
        const next = { ...base };
        const c = decl(style, "color");
        if (c) next.color = c;
        const bg = decl(style, "background-color");
        if (bg) next.shd = bg;
        if (n.tag === "a") next.u = true;
        out.push(runsFrom(n.children, next));
      }
    }
  }
  return out.join("");
}

const pPr = (style?: string, align?: string) => {
  const pr = [style ? `<w:pStyle w:val="${style}"/>` : "", align && align !== "left" ? `<w:jc w:val="${align}"/>` : ""].join("");
  return pr ? `<w:pPr>${pr}</w:pPr>` : "";
};
const paraFrom = (nodes: Node[], base: RunProps = {}, style?: string, align?: string) =>
  `<w:p>${pPr(style, align)}${runsFrom(nodes, base) || '<w:r><w:t xml:space="preserve"></w:t></w:r>'}</w:p>`;
/** Kept for the places that genuinely have a plain string (title, tab name). */
const para = (text: string, style?: string, align?: string) =>
  `<w:p>${pPr(style, align)}${textRun(unesc(text))}</w:p>`;
const pageBreak = () => '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const HR_PARA = '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="BFBFBF"/></w:pBdr></w:pPr></w:p>';

const plainText = (n: Node): string =>
  n.type === "text" ? unesc(n.text) : n.children.map(plainText).join("");
const hasInk = (nodes: Node[]) => nodes.some((n) => (n.type === "text" ? n.text.trim() : plainText(n).trim() || n.tag === "br"));

/** Descendants with the given tag, not crossing into a nested table. */
function descend(nodes: Node[], tag: string, stopAt?: string): ElNode[] {
  const out: ElNode[] = [];
  for (const n of nodes) {
    if (n.type !== "el") continue;
    if (n.tag === tag) { out.push(n); continue; }
    if (n.tag !== stopAt) out.push(...descend(n.children, tag, stopAt));
  }
  return out;
}

/** <table> → <w:tbl>. Cell content goes through blocks(), so a cell's own <p>/<ul> works. */
function tableXml(node: ElNode): string {
  const rows = descend(node.children, "tr", "table");
  if (!rows.length) return "";
  const cellsOf = (tr: ElNode) => tr.children.filter((c): c is ElNode => c.type === "el" && (c.tag === "td" || c.tag === "th"));
  const cols = Math.max(1, ...rows.map((r) => cellsOf(r).length));
  const grid = `<w:tblGrid>${Array.from({ length: cols }, () => '<w:gridCol w:w="2400"/>').join("")}</w:tblGrid>`;
  const borders = '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/></w:tblBorders>';
  const body = rows.map((tr) => `<w:tr>${cellsOf(tr).map((c) => {
    const head = c.tag === "th";
    const span = /^\d{1,3}$/.test(attr(c.attrs, "colspan")) ? Number(attr(c.attrs, "colspan")) : 1;
    const inner: string[] = [];
    emitBlocks(c.children, inner, head ? { b: true } : {});
    const props = `<w:tcW w:w="2400" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}${head ? '<w:shd w:val="clear" w:fill="F3F4F6"/>' : ""}`;
    return `<w:tc><w:tcPr>${props}</w:tcPr>${inner.join("") || para("")}</w:tc>`;
  }).join("")}</w:tr>`).join("");
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>${borders}</w:tblPr>${grid}${body}</w:tbl>`;
}

function emitListItem(li: ElNode, marker: string, out: string[], base: RunProps) {
  const nested = li.children.filter((c): c is ElNode => c.type === "el" && (c.tag === "ul" || c.tag === "ol"));
  const own = li.children.filter((c) => !nested.includes(c as ElNode));
  out.push(`<w:p>${pPr("ListParagraph")}${textRun(marker, base)}${runsFrom(own, base)}</w:p>`);
  for (const n of nested) emitBlock(n, out, base);
}

function emitBlock(n: ElNode, out: string[], base: RunProps) {
  switch (n.tag) {
    case "hr": out.push(HR_PARA); return;
    case "table": out.push(tableXml(n)); return;
    case "ul": case "ol": {
      let k = 0;
      for (const c of n.children) {
        if (c.type !== "el") continue;
        if (c.tag === "li") emitListItem(c, n.tag === "ol" ? `${++k}. ` : "• ", out, base);
        else emitBlock(c, out, base);
      }
      return;
    }
    case "li": emitListItem(n, "• ", out, base); return;
    case "pre": {
      // A code block keeps its line breaks — one paragraph per line, monospaced.
      for (const line of plainText(n).replace(/\n$/, "").split("\n")) out.push(`<w:p>${pPr("Quote")}${textRun(line, { ...base, code: true })}</w:p>`);
      return;
    }
    case "blockquote": {
      const inner: string[] = [];
      emitBlocks(n.children, inner, base, "Quote");
      out.push(...(inner.length ? inner : [para("")]));
      return;
    }
    case "div": case "section": case "article": case "figure": case "figcaption":
    case "thead": case "tbody": case "tfoot": case "tr":
      emitBlocks(n.children, out, base);
      return;
    default: {
      const style = /^h[1-6]$/.test(n.tag) ? `Heading${n.tag[1]}` : undefined;
      const align = /text-align:\s*(center|right|justify)/i.exec(attr(n.attrs, "style"))?.[1];
      out.push(paraFrom(n.children, base, style, align));
    }
  }
}

/**
 * A run of nodes → block-level WordprocessingML.
 *
 * >>> Loose inline content between blocks is COLLECTED into its own paragraph rather than dropped —
 * text a person typed and could see on screen must appear in the export.
 */
function emitBlocks(nodes: Node[], out: string[], base: RunProps = {}, forceStyle?: string) {
  let inline: Node[] = [];
  const flush = () => {
    if (inline.length && hasInk(inline)) out.push(paraFrom(inline, base, forceStyle));
    inline = [];
  };
  for (const n of nodes) {
    if (n.type === "text" || !BLOCK.has(n.tag)) { inline.push(n); continue; }
    flush();
    if (forceStyle && n.tag === "p") out.push(paraFrom(n.children, base, forceStyle));
    else emitBlock(n, out, base);
  }
  flush();
}

/** One page/section of HTML → block-level WordprocessingML. */
function blocks(html: string): string {
  if (!html?.trim()) return para("");
  const out: string[] = [];
  emitBlocks(parseHtml(html), out);
  return out.join("") || para("");
}

export interface DocxInput {
  title: string;
  /** Simple note: one HTML body. Doc note: its tabs, each with pages. */
  content?: string;
  tabs?: { title: string; pages: string[] }[];
  header?: string | null;
  footer?: string | null;
  /** Auto "Page X of Y" in the footer — real Word PAGE/NUMPAGES fields, so Word recomputes them. */
  pageNumbers?: boolean;
}

/* A live Word field (PAGE / NUMPAGES). Word evaluates these itself, so the numbers stay correct
   when the document is edited — a literal number would freeze at export time. */
const field = (instr: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const pageNumberPara = () =>
  `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>${field("PAGE")}<w:r><w:t xml:space="preserve"> of </w:t></w:r>${field("NUMPAGES")}</w:p>`;

/** Build a .docx. Tabs become sections (new page + heading); pages are separated by page breaks. */
export function noteToDocx(input: DocxInput): Buffer {
  const parts: string[] = [para(input.title, "Heading1")];
  if (input.tabs?.length) {
    input.tabs.forEach((tab, ti) => {
      if (ti > 0) parts.push(pageBreak());
      if (input.tabs!.length > 1) parts.push(para(tab.title, "Heading2"));
      (tab.pages.length ? tab.pages : [""]).forEach((page, pi) => {
        if (pi > 0) parts.push(pageBreak());
        parts.push(blocks(page));
      });
    });
  } else {
    parts.push(blocks(input.content || ""));
  }

  const hasHeader = !!input.header?.trim();
  const hasFooter = !!input.footer?.trim() || !!input.pageNumbers;
  const sectRefs = `${hasHeader ? '<w:headerReference w:type="default" r:id="rIdH"/>' : ""}${hasFooter ? '<w:footerReference w:type="default" r:id="rIdF"/>' : ""}`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${parts.join("")}<w:sectPr>${sectRefs}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1134" w:bottom="1417" w:left="1134" w:header="708" w:footer="708"/></w:sectPr></w:body></w:document>`;

  const hdrXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${para(input.header || "")}</w:hdr>`;
  const ftrXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${input.footer?.trim() ? para(input.footer) : ""}${input.pageNumbers ? pageNumberPara() : ""}</w:ftr>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${hasHeader ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ""}${hasFooter ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hasHeader ? '<Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : ""}${hasFooter ? '<Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ""}</Relationships>`;

  const entries: Entry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
    { name: "word/document.xml", data: Buffer.from(document, "utf8") },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(docRels, "utf8") },
  ];
  if (hasHeader) entries.push({ name: "word/header1.xml", data: Buffer.from(hdrXml, "utf8") });
  if (hasFooter) entries.push({ name: "word/footer1.xml", data: Buffer.from(ftrXml, "utf8") });
  return zip(entries);
}
