/**
 * The styles table (§2.7): CSS, SCSS, Less, Tailwind and HTML give NAMES ONLY (`s` rows), never
 * graph nodes. `globals.css` alone yields hundreds of selectors; in the ranking graph they would
 * swamp every real definition.
 *
 * - CSS / SCSS / Less: class and id selectors (`.btn`, `#main`), custom property names (`--x`,
 *   never values), `@keyframes`, `@layer`.
 * - Tailwind v4: `@theme { --color-brand: … }` names (`token`), `@utility name`, and `@apply a b`
 *   as references. Tailwind v3: the keys of `theme` / `theme.extend` in `tailwind.config.*`, read
 *   as text; >>> RESTRICTION: the config is never evaluated (§2.7).
 * - HTML / Jinja / EJS / Handlebars: `id="x"`, inline handler calls (`onclick="fn()"`) as
 *   references. `customElements.define("x-y")` in script gives `custom_element`.
 * >>> RULE (§15.1): no CSS value, no attribute value other than an id, no text content is kept.
 */
import { LIMITS, validRefName, validStyleName } from "../engine/index.mjs";

const lineAt = (starts, off) => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
  return lo + 1;
};
const lineStarts = (text) => { const s = [0]; for (let i = 0; i < text.length; i++) if (text[i] === "\n") s.push(i + 1); return s; };
const blankComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

class Table {
  constructor() { this.rows = []; this.seen = new Set(); this.refs = new Map(); }
  add(name, kind, line) {
    const key = `${kind}\0${name}`;
    if (this.seen.has(key) || this.rows.length >= LIMITS.MAX_STYLES_PER_FILE || !validStyleName(name)) return;
    this.seen.add(key);
    this.rows.push([name, kind, line]);
  }
  ref(name, line) {
    if (!validRefName(name)) return;
    const e = this.refs.get(name) || { bare: 0, member: 0, lines: [] };
    e.bare++;
    if (e.lines.length < LIMITS.MAX_REF_LINES_PER_NAME && !e.lines.includes(line)) e.lines.push(line);
    this.refs.set(name, e);
  }
}

/**
 * CSS-family text (a whole file, or a `<style>` block placed at its own lines).
 * @param {string} text
 * @param {Table} [table]
 */
export function cssStyles(text, table = new Table()) {
  const t = blankComments(text);
  const starts = lineStarts(t);
  // @theme blocks (Tailwind v4): their custom properties are design tokens
  const themes = [];
  for (const m of t.matchAll(/@theme\b[^{]*\{/g)) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < t.length && depth; i++) { if (t[i] === "{") depth++; else if (t[i] === "}") depth--; }
    themes.push([m.index, i]);
  }
  const inTheme = (off) => themes.some(([a, b]) => off >= a && off < b);
  for (const m of t.matchAll(/(--[A-Za-z_][\w-]*)\s*:/g)) table.add(m[1], inTheme(m.index) ? "token" : "css_var", lineAt(starts, m.index));
  for (const m of t.matchAll(/@keyframes\s+([A-Za-z_-][\w-]*)/g)) table.add(m[1], "keyframes", lineAt(starts, m.index));
  for (const m of t.matchAll(/@layer\s+([\w\s,-]+?)\s*[{;]/g)) for (const n of m[1].split(",")) table.add(n.trim(), "layer", lineAt(starts, m.index));
  for (const m of t.matchAll(/@utility\s+([A-Za-z_-][\w-]*)/g)) table.add(m[1], "utility", lineAt(starts, m.index));
  for (const m of t.matchAll(/@apply\s+([^;}\n]+)/g)) for (const n of m[1].trim().split(/\s+/)) if (/^[A-Za-z_][\w-]*$/.test(n)) table.ref(n, lineAt(starts, m.index));
  // selectors: the text before each `{` that is not an at-rule, outside declaration blocks
  let depth = 0, start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "{") {
      const prelude = t.slice(start, i);
      // a declaration before this `{` ended at its `;`, so the prelude is a selector list or an at-rule
      if (!/^\s*@/.test(prelude)) {
        const at = start;
        for (const s of prelude.replace(/\([^)]*\)/g, (x) => x.replace(/[.#]/g, " ")).replace(/\[[^\]]*\]/g, " ").matchAll(/(^|[^\w-])([.#])(-?[A-Za-z_][\w-]*)/g)) {
          table.add(s[2] + s[3], "selector", lineAt(starts, at + s.index + s[1].length));
        }
      }
      depth++;
      start = i + 1;
    } else if (c === "}") { depth = Math.max(0, depth - 1); start = i + 1; }
    else if (c === ";") start = i + 1;
  }
  return table;
}

/** `tailwind.config.{js,cjs,mjs,ts}`: `theme` and `theme.extend` keys as tokens (`colors.brand`). */
export function tailwindTokens(text, table = new Table()) {
  const t = blankComments(text).replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  const starts = lineStarts(t);
  const theme = /\btheme\s*:\s*\{/.exec(t);
  if (!theme) return table;
  const walk = (from, path) => {
    // keys of the object that opens at `from` ("{"), down to two levels below a category
    let depth = 0;
    for (let i = from; i < t.length; i++) {
      const c = t[i];
      if (c === "{") { depth++; continue; }
      if (c === "}") { depth--; if (depth === 0) return i; continue; }
      if (depth !== 1) continue;
      const m = /^\s*(?:(["'])([^"'\n]+)\1|([A-Za-z_$][\w$-]*))\s*:\s*/.exec(t.slice(i, i + 200));
      if (!m || (i > 0 && !/[{,\s]/.test(t[i - 1]))) continue;
      const key = m[2] ?? m[3];
      const valueAt = i + m[0].length;
      if (key === "extend" && path.length === 0 && t[valueAt] === "{") { i = walk(valueAt, path); continue; }
      const name = [...path, key].join(".");
      if (path.length >= 1) table.add(name, "token", lineAt(starts, i + m[0].indexOf(key)));
      if (t[valueAt] === "{" && path.length < 2) { i = walk(valueAt, [...path, key]); continue; }
      i = valueAt - 1;
    }
    return t.length;
  };
  walk(theme.index + theme[0].length - 1, []);
  return table;
}

/** HTML-family text: ids, inline handler calls; `<style>` blocks through `cssStyles`. */
export function htmlStyles(text, table = new Table()) {
  const t = text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  const starts = lineStarts(t);
  for (const m of t.matchAll(/\sid\s*=\s*(["'])([A-Za-z_][\w-]*)\1/g)) table.add(`#${m[2]}`, "html_id", lineAt(starts, m.index));
  for (const m of t.matchAll(/\son[a-z]+\s*=\s*(["'])\s*([A-Za-z_$][\w$]*)\s*\(/g)) table.ref(m[2], lineAt(starts, m.index));
  for (const m of t.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const before = t.slice(0, m.index + m[0].indexOf(">") + 1).replace(/[^\n]/g, " ");
    cssStyles(before + m[1], table);
  }
  return table;
}

/** `customElements.define("x-y", …)` in script text. */
export function customElements(text, table = new Table()) {
  const starts = lineStarts(text);
  for (const m of text.matchAll(/\bcustomElements\.define\(\s*(["'`])([a-z][\w]*-[\w-]*)\1/g)) table.add(m[2], "custom_element", lineAt(starts, m.index));
  return table;
}

export const newTable = () => new Table();
