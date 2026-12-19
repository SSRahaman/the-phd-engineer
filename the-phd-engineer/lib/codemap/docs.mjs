/**
 * Component docs (§2.6, clouddocs A1): which `.md` explains each file, at which line each
 * definition is named in it, and the doc table (headings only) of every `.md` in the scope.
 *
 * The doc of a file is the first match of:
 *   1. a sibling `<base>.md` (`PeopleTab.md` beside `PeopleTab.tsx`): line 1, its first heading;
 *   2. the folder's `README.md`: the first heading holding `<base>` or `<base>.<ext>` as a whole
 *      word (case-insensitive), else the first line holding `<base>.<ext>`;
 *   3. the nearest ancestor `README.md` inside the scope (its own folder's first): line 1;
 *   4. none.
 * A definition's `docLine` is, in that doc, the first heading holding its name, else the first line
 * holding `` `name` `` or `` `name( ``; otherwise 0.
 * >>> RULE (§15.1): only headings are kept (≤ 200 per doc, ≤ 120 chars, scrubbed); the body text
 * of a doc is read for the two lookups above and never stored. Lines inside fenced code blocks
 * are not headings.
 */
import { LIMITS, scrubProse } from "./engine/index.mjs";

const MAX_MENTIONS = 4000;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Read one Markdown file for the doc table and the lookups.
 * @param {string} text
 * @returns {{ h: Array<[number, number, string]>, t: Record<string, number>, f: Record<string, number> }}
 *   `h` headings `[line, level, text]`; `t` backticked names → first line; `f` file names → first line
 */
export function readDoc(text) {
  const h = [];
  const t = new Map();
  const f = new Map();
  let fence = null;
  const lines = String(text).split("\n");
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    const fm = /^\s{0,3}(```|~~~)/.exec(line);
    if (fm) { fence = fence === null ? fm[1] : fence === fm[1] ? null : fence; return; }
    if (fence) return;
    const hm = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (hm && h.length < LIMITS.MAX_HEADINGS_PER_DOC) {
      let text = scrubProse(hm[2].replace(/\s+/g, " ").trim());
      if (text.length > LIMITS.MAX_HEADING) text = text.slice(0, LIMITS.MAX_HEADING - 1) + "…";
      if (text) h.push([i + 1, hm[1].length, text]);
    }
    for (const m of line.matchAll(/`([A-Za-z_$][\w$.:#/-]{0,199})(?:`|\()/g)) if (t.size < MAX_MENTIONS && !t.has(m[1])) t.set(m[1], i + 1);
    for (const m of line.matchAll(/[\w@+-][\w.@+-]*\.[A-Za-z][A-Za-z0-9]{0,5}\b/g)) if (f.size < MAX_MENTIONS && !f.has(m[0])) f.set(m[0], i + 1);
  });
  return { h, t: Object.fromEntries(t), f: Object.fromEntries(f) };
}

const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const join = (d, n) => (d ? `${d}/${n}` : n);
const README = ["README.md", "Readme.md", "readme.md"];

/**
 * The component doc of `rel` (§2.6), or null.
 * @param {string} rel
 * @param {Map<string, { h: Array, t: object, f: object }>} docs every `.md` of the scope, read
 * @returns {{ p: string, ln: number, h: string | null } | null}
 */
export function docFor(rel, docs) {
  const dir = dirOf(rel);
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const base = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  const first = (d) => (d.h[0] ? d.h[0][2] : null);
  const sibling = join(dir, `${base}.md`);
  if (docs.has(sibling) && sibling !== rel) return { p: sibling, ln: 1, h: first(docs.get(sibling)) };
  const readme = README.map((r) => join(dir, r)).find((p) => docs.has(p));
  if (readme) {
    const d = docs.get(readme);
    const word = new RegExp(`(?<![\\w.-])(?:${escapeRe(base)}|${escapeRe(name)})(?![\\w-])`, "i");
    const head = d.h.find((x) => word.test(x[2]));
    if (head) return { p: readme, ln: head[0], h: head[2] };
    if (Object.hasOwn(d.f, name)) return { p: readme, ln: d.f[name], h: null };
  }
  // >>> CHOICE: "the nearest ancestor README" counts the file's own folder first (its README
  // explains the folder even when it does not name the file), then each parent up to the root
  for (let d = dir; ; d = dirOf(d)) {
    const p = README.map((r) => join(d, r)).find((x) => docs.has(x));
    if (p) return { p, ln: 1, h: first(docs.get(p)) };
    if (!d) return null;
  }
}

/** The line in `doc` that names definition `name` (§2.6 `docLine`), or 0. */
export function docLineFor(name, doc) {
  if (!doc) return 0;
  const word = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`);
  const head = doc.h.find((x) => word.test(x[2]));
  if (head) return head[0];
  return Object.hasOwn(doc.t, name) ? doc.t[name] : 0;
}
