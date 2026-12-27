/**
 * Tier 0: the regular-expression extractor (§3.2). One pass per file, no dependency, every language
 * of §4.1; the same FileRecord shape as tier 1, with `t: "rx"`.
 *
 * What it does, in order:
 *   1. masks comments and literal contents (`mask.mjs`), so nothing inside a string or a comment
 *      becomes a definition or a reference, and braces inside strings open nothing;
 *   2. finds definitions with the per-language rules (`rules.mjs`), their end lines (the matching
 *      brace, the indentation block, Ruby's `end`), their parents and flags; a definition inside a
 *      function body is a local and is dropped (§2.4);
 *   3. builds `sig` and `doc` (`sig.mjs`, §2.3);
 *   4. scans identifiers for references, with the keyword stoplist, member access (`x.name`,
 *      `x?.name`, `x->name`, `X::name`) told from bare names, and the approximate binding filter;
 *   5. collects import statements for `resolve.mjs` (resolved later, against the whole file list).
 *
 * >>> CHOICE (README.md "Choices made while building"): §3.2 says the regex tier gets no
 * local-binding filter. This one approximates it for the first-class languages (TS, TSX, JS,
 * Python, Go, Rust, Java): parameters, declarators, destructuring, loop, catch, `with`/`except
 * as` and closure parameters bind a name inside the function they are in, and a bare reference
 * to that name inside it is dropped. The spike measured locals shadowing global names as the
 * main error of name-only resolution (3,780 of the aider-style errors; 5,570 for regex).
 * >>> RESTRICTION: every pattern is applied line-anchored to masked text, with bounded scans
 * (at most 200 lines looked ahead for a body), so a hostile file cannot make it slow beyond the
 * size cap the builder enforces (1.5 MB).
 */
import { FLAG, LIMITS, validDefName, validRefName } from "../engine/index.mjs";
import { FAMILY } from "../langs.mjs";
import { maskSource } from "./mask.mjs";
import { BODY, FN_VALUE, KEYWORDS, RULES } from "./rules.mjs";
import { docAbove, makeSig, pyDocstring } from "./sig.mjs";
import { importsOf } from "./imports.mjs";
import { applyFrameworks } from "./frameworks.mjs";
import { cssStyles, customElements, htmlStyles, newTable, tailwindTokens } from "./styles.mjs";
import { readDoctype } from "./doctype.mjs";

const VALUE_KINDS = new Set(["constant", "variable", "field", "property", "type", "value", "groupValue", "config"]);
const CONTAINER_KINDS = new Set(["class", "interface", "trait", "struct", "enum", "namespace", "module", "impl", "extension"]);
const MEMBER_KINDS = new Set(["method", "constructor", "field", "property"]);
const FIRST_CLASS = new Set(["typescript", "tsx", "javascript", "python", "go", "rust", "java"]);
const NEWLINE_ENDS = new Set(["go", "kotlin", "swift", "python", "ruby"]);
const JS_LIKE = new Set(["typescript", "tsx", "javascript"]);
const MAX_LOOKAHEAD_LINES = 200;

const indexed = new Map();
/** The rule's regex with the `d` flag (match indices), compiled once. */
const withIndices = (re) => {
  if (!indexed.has(re)) indexed.set(re, new RegExp(re.source, re.flags.includes("d") ? re.flags : re.flags + "d"));
  const r = indexed.get(re);
  r.lastIndex = 0;
  return r;
};

/** Bracket structure of the code mask: matching pairs and brace depth at each line start. */
function structure(code, lineStarts) {
  const braceClose = new Map(), parenClose = new Map(), parenOpen = new Map();
  const braceStack = [], parenStack = [];
  const depthAtLine = new Int32Array(lineStarts.length + 1);
  const parenAtLine = new Int32Array(lineStarts.length + 1);
  let line = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "\n") { line++; depthAtLine[line] = braceStack.length; parenAtLine[line] = parenStack.length; continue; }
    if (c === "{") braceStack.push(i);
    else if (c === "}") { const o = braceStack.pop(); if (o !== undefined) braceClose.set(o, i); }
    else if (c === "(" || c === "[") parenStack.push(i);
    else if (c === ")" || c === "]") { const o = parenStack.pop(); if (o !== undefined) { parenClose.set(o, i); parenOpen.set(i, o); } }
  }
  return { braceClose, parenClose, parenOpen, depthAtLine, parenAtLine };
}

/**
 * What every rule here reads of a file: its masks, its lines and its bracket structure. Offsets and line numbers (from 0) are the
 * ones of `text`. `lib/index/frappeApi.mjs` starts from it as well, without the definitions and references of the map.
 * @param {string} text
 * @param {{ lang: string, rel: string }} o
 */
export function codeContext(text, { lang, rel }) {
  const family = FAMILY[lang] || "c";
  const { nocom, code } = maskSource(text, lang, family);
  const lines = text.split("\n");
  const codeLines = code.split("\n");
  const lineStarts = new Array(lines.length);
  for (let i = 0, off = 0; i < lines.length; i++) { lineStarts[i] = off; off += lines[i].length + 1; }
  const lineOf = (off) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const st = structure(code, lineStarts);
  const indentOf = (i) => { const m = /^[ \t]*/.exec(lines[i] ?? ""); return m[0].replace(/\t/g, "        ").length; };
  return { text, lang, rel, family, nocom, code, lines, codeLines, lineStarts, lineOf, st, indentOf };
}

/**
 * Extract one file's definitions, references and imports with the regex tier.
 * @param {string} text the file's text
 * @param {{ lang: string, rel: string }} o
 * @returns {{ n: number, d: Array, r: object, imports: object[], spans: Array<[number, number]>, defs: object[], ctx: object }}
 *   `d` FileRecord definition tuples; `r` the references map; `imports` raw import statements;
 *   `defs` the definition objects (frameworks read and extend them); `ctx` the masks and helpers
 */
export function extractCode(text, { lang, rel }) {
  const ctx = codeContext(text, { lang, rel }), { lines } = ctx;

  const cands = findCandidates(ctx);
  const defs = classify(ctx, cands);
  const { imports, spans } = importsOf(ctx);
  ctx.importSpans = spans;
  ctx.defs = defs;
  // §2.5 rules 5 and 6: `import {A as B}` makes B a use of A; `ns.x` through a namespace import (and
  // `pkg.Name` through a Go or Python import, `module::name` in Rust) is a use of x, not a member
  ctx.alias = new Map();
  ctx.nsNames = new Set();
  for (const imp of imports) {
    if (imp.ns) ctx.nsNames.add(imp.ns);
    for (const [imported, local] of imp.names || []) {
      if (imported !== local && imported !== "default" && imported !== "*") ctx.alias.set(local, imported);
      if (lang === "python") ctx.nsNames.add(local);
    }
    if (lang === "go" && !imp.ns) ctx.nsNames.add(imp.s.split("/").pop().replace(/^go-|[.-]go$/g, "").replace(/\W/g, ""));
  }
  ctx.scopes = FIRST_CLASS.has(lang) ? localScopes(ctx, cands) : [];
  const refs = scanRefs(ctx);
  return { n: lines.length, defs, refs, imports, ctx };
}

// ---- 1. candidates ------------------------------------------------------------------------------

function findCandidates(ctx) {
  const { lang, nocom } = ctx;
  const rules = RULES[lang] || [];
  const seen = new Map();
  const goGroups = lang === "go" ? goGroupRanges(ctx) : [];
  for (const rule of rules) {
    for (const m of nocom.matchAll(withIndices(rule.re))) {
      let name = m[rule.name];
      if (!name) continue;
      let nameOff = m.indices[rule.name][0];
      if (seen.has(nameOff)) continue;
      let kind = typeof rule.kind === "function" ? rule.kind(m) : rule.kind;
      if (rule.goGroup && /^[ \t]/.test(m[0])) {
        const g = goGroups.find((r) => r.start < m.index && m.index < r.end);
        if (!g) continue;
        if (rule.goGroup === "type" && g.kw !== "type") continue;
        if (rule.goGroup === "value") { if (g.kw === "type") continue; kind = g.kw === "const" ? "constant" : "variable"; }
      } else if (rule.goGroup === "value") continue;
      let parentName = null;
      if (rule.cfunc && name.includes("::")) {
        const parts = name.split("::");
        name = parts.pop();
        parentName = parts.pop();
        nameOff += m[rule.name].length - name.length;
      }
      if (rule.dartMember && name.includes(".")) { parentName = name.split(".")[0]; name = name.split(".")[1]; nameOff += parentName.length + 1; }
      if ((KEYWORDS[lang] || new Set()).has(name) && !(rule.ctor || kind === "constructor")) continue;
      const line = ctx.lineOf(nameOff);
      const exp = rule.exp ? rule.exp(m, name) : null;
      const c = { name, kind, line, nameOff, at: m.index, rule, exp, parentName, recv: rule.recv ? m[rule.recv] || null : null, decl: rule.decl ? m[rule.decl] : null };
      bodyOf(ctx, c);
      if (rule.needsBody && c.bodyOpen < 0 && !c.oneLine) continue;
      seen.set(nameOff, c);
    }
  }
  return [...seen.values()].sort((a, b) => a.nameOff - b.nameOff);
}

/** Go `type ( … )`, `const ( … )`, `var ( … )` groups as offset ranges. */
function goGroupRanges(ctx) {
  const out = [];
  for (const m of ctx.code.matchAll(/^(type|const|var)[ \t]*\(/gm)) {
    const open = m.index + m[0].length - 1;
    const close = ctx.st.parenClose.get(open);
    if (close !== undefined) out.push({ kw: m[1], start: open, end: close });
  }
  return out;
}

/** Where a candidate's body is: sets `end` (0-based line), `bodyOpen` / `bodyClose` offsets. */
function bodyOf(ctx, c) {
  const { lang, code, st, lineOf, lines } = ctx;
  c.bodyOpen = -1; c.bodyClose = -1; c.end = c.line; c.headerEnd = c.line;
  const mode = BODY[lang] || "brace";
  if (mode === "indent") return indentBody(ctx, c);
  if (mode === "end") return rubyBody(ctx, c);
  const valueLike = VALUE_KINDS.has(c.kind) && !(c.kind === "value" && c.rule.func);
  const limit = Math.min(code.length, ctx.lineStarts[Math.min(lines.length - 1, c.line + MAX_LOOKAHEAD_LINES)] + 1 || code.length);
  let depth = 0;
  for (let i = c.nameOff + c.name.length; i < limit; i++) {
    const ch = code[i];
    if (ch === "(" || ch === "[") { const close = st.parenClose.get(i); if (close !== undefined) { i = close; continue; } depth++; continue; }
    if (ch === ")" || ch === "]") { depth--; if (depth < 0) { c.end = lineOf(i); return; } continue; }
    if (depth > 0) continue;
    if (ch === "{") {
      const close = st.braceClose.get(i);
      c.bodyOpen = i;
      c.bodyClose = close ?? i;
      c.headerEnd = lineOf(i);
      c.end = lineOf(close ?? i);
      if (!valueLike || c.kind === "value") return;
      // a value whose initialiser is an object or a class body: the statement goes on after it
      if (close === undefined) return;
      i = close;
      continue;
    }
    if (ch === ";") { c.end = lineOf(i); c.oneLine = c.bodyOpen < 0; return; }
    if (ch === "\n" && (valueLike || NEWLINE_ENDS.has(lang))) {
      const here = ctx.codeLines[lineOf(i)].trim();
      const next = nextCodeLine(ctx, lineOf(i) + 1);
      const continues = /[=,(+\-*/|&?:.]$|=>$/.test(here) || (next !== null && /^[.?:+|&)\]}]|^=>/.test(next) && !/^}/.test(next));
      if (!continues) { c.end = lineOf(i); c.oneLine = c.bodyOpen < 0; return; }
    }
  }
  // nothing ended it within the look-ahead: a one-line definition
  c.end = c.line;
}

const nextCodeLine = (ctx, from) => {
  for (let k = from; k < Math.min(ctx.codeLines.length, from + 5); k++) { const t = ctx.codeLines[k].trim(); if (t) return t; }
  return null;
};

function indentBody(ctx, c) {
  const { codeLines, st, indentOf } = ctx;
  // the header ends where brackets close and the line ends with `:` (or the statement ends)
  let h = c.line;
  while (h < codeLines.length - 1 && h < c.line + MAX_LOOKAHEAD_LINES && (st.parenAtLine[h + 1] > 0)) h++;
  c.headerEnd = h;
  const isBlock = /:\s*$/.test(codeLines[h]) || /:\s*\S/.test(codeLines[h]) && !VALUE_KINDS.has(c.kind);
  if (VALUE_KINDS.has(c.kind) || !isBlock) { c.end = h; return; }
  const base = indentOf(c.line);
  let last = h;
  for (let k = h + 1; k < codeLines.length; k++) {
    if (!codeLines[k].trim()) continue;
    if (st.parenAtLine[k] > 0) { last = k; continue; }
    if (indentOf(k) <= base) break;
    last = k;
  }
  c.end = last;
  c.bodyIndent = null;
  for (let k = h + 1; k <= last; k++) if (codeLines[k].trim() && st.parenAtLine[k] === 0) { c.bodyIndent = indentOf(k); break; }
}

function rubyBody(ctx, c) {
  const { codeLines, indentOf } = ctx;
  if (VALUE_KINDS.has(c.kind)) return;
  if (/\bend\s*$/.test(codeLines[c.line]) && /;/.test(codeLines[c.line])) return;
  const base = indentOf(c.line);
  let last = c.line;
  for (let k = c.line + 1; k < codeLines.length; k++) {
    const t = codeLines[k].trim();
    if (!t) continue;
    if (indentOf(k) === base && /^end\b/.test(t)) { c.end = k; break; }
    if (indentOf(k) < base) { c.end = last; break; }
    last = k;
    c.end = k;
  }
  c.bodyIndent = null;
  for (let k = c.line + 1; k < c.end; k++) if (codeLines[k].trim()) { c.bodyIndent = indentOf(k); break; }
}

// ---- 2. which candidates are definitions --------------------------------------------------------

const insideBody = (outer, c) => (outer.bodyOpen >= 0 ? outer.bodyOpen < c.nameOff && c.nameOff < outer.bodyClose : outer.line < c.line && c.line <= outer.end);

function classify(ctx, cands) {
  const { lang, st, lineStarts, code } = ctx;
  const indentMode = BODY[lang] === "indent" || BODY[lang] === "end";
  const funcs = cands.filter((c) => c.rule.func || (c.kind === "value" && isFnValue(ctx, c)));
  const containers = cands.filter((c) => c.rule.container);
  const depthAt = (off) => {
    const line = ctx.lineOf(off);
    let d = st.depthAtLine[line];
    for (let i = lineStarts[line]; i < off; i++) { if (code[i] === "{") d++; else if (code[i] === "}") d--; }
    return d;
  };
  const lineDepth = (c) => st.depthAtLine[c.line];
  const bodyDepth = (k) => (k.bodyOpen >= 0 ? depthAt(k.bodyOpen) + 1 : -1);

  const kept = [];
  for (const c of cands) {
    if (funcs.some((f) => f !== c && insideBody(f, c))) continue;          // a local of a function
    const encl = containers.filter((k) => k !== c && insideBody(k, c)).sort((a, b) => b.nameOff - a.nameOff);
    const inner = encl[0] || null;
    const where = c.rule.where;
    let member = false;
    if (inner && !inner.rule.ns) {
      // directly in the container's body?
      const direct = indentMode ? (inner.bodyIndent !== null && ctx.indentOf(c.line) === inner.bodyIndent) : lineDepth(c) === bodyDepth(inner);
      if (!direct) continue;
      if (where === "top") continue;
      if (c.rule.inKind && inner.kind !== c.rule.inKind) continue;
      member = true;
      c.container = inner;
    } else {
      if (where === "member") continue;
      const expect = inner ? (indentMode ? inner.bodyIndent : bodyDepth(inner)) : 0;
      const at = indentMode ? ctx.indentOf(c.line) : lineDepth(c);
      if (at !== expect) continue;
      c.container = inner;
    }
    let kind = c.kind;
    if (kind === "value") {
      if (isFnValue(ctx, c)) kind = "function";
      else if (lang === "python") kind = /^[A-Z][A-Z0-9_]*$/.test(c.name) ? "constant" : "variable";
      else kind = c.decl === "const" ? "constant" : "variable";
    }
    if (member && (kind === "function")) kind = c.name === "__init__" || (lang === "swift" && c.name === "init") ? "constructor" : "method";
    if (member && (kind === "constant" || kind === "variable") && (lang === "kotlin" || lang === "swift")) kind = "property";
    if (member && lang === "python" && kind === "field") kind = "field";
    if (c.rule.cmember && c.container && c.name === c.container.name) kind = "constructor";
    if (c.rule.cmember && c.name.startsWith("~")) kind = "method";
    if (c.rule.ctor && (!c.container || c.name !== c.container.name)) continue;
    if (c.rule.dartMember && c.container && (c.name === c.container.name || c.parentName === c.container.name)) kind = "constructor";
    if (c.parentName && kind === "function") kind = "method";
    if (c.recv) kind = "method";
    if (c.rule.pseudo) { c.pseudo = true; kept.push({ c, kind }); continue; }
    kept.push({ c, kind });
  }

  // exported flag, parent, sig, doc
  const defs = [];
  const indexOfCand = new Map();
  for (const { c, kind } of kept) {
    if (c.pseudo) continue;
    if (!validDefName(c.name, kind, false)) continue;
    if (lang !== "python" && lang !== "go" && lang !== "dart" && kind === "variable" && !c.container && !exported(ctx, c)) continue;
    if (lang === "python" && kind === "variable" && c.name.startsWith("_")) continue;
    const d = { name: c.name, kind, line: c.line + 1, end: c.end + 1, parent: -1, flags: 0, doc: null, sig: "", cand: c, framework: false };
    if (exported(ctx, c)) d.flags |= FLAG.EXPORTED;
    if (MEMBER_KINDS.has(kind)) d.flags |= FLAG.MEMBER;
    indexOfCand.set(c, defs.length);
    defs.push(d);
  }
  const byName = (n) => defs.findIndex((x) => x.name === n && CONTAINER_KINDS.has(x.kind));
  for (const d of defs) {
    const c = d.cand;
    let p = c.container;
    if (p && p.pseudo) d.parent = byName(lastSegment(p.name));
    else if (p) d.parent = indexOfCand.has(p) ? indexOfCand.get(p) : -1;
    if (d.parent < 0 && c.recv) d.parent = byName(c.recv);
    if (d.parent < 0 && c.parentName) d.parent = byName(c.parentName);
    if (c.recv || c.parentName || (c.container && c.container.pseudo)) d.flags |= FLAG.MEMBER;
    if (c.container && c.container.pseudo && d.kind === "function") d.kind = "method";
    if (d.parent === defs.indexOf(d)) d.parent = -1;
    const { sig, trimmed } = makeSig(ctx.lines[c.line], { kind: d.kind, lang, name: d.name });
    d.sig = sig;
    if (trimmed) d.flags |= FLAG.TRIMMED;
    d.doc = (lang === "python" && (d.kind === "function" || d.kind === "method" || d.kind === "class" || d.kind === "constructor") ? pyDocstring(ctx.lines, c.headerEnd) : null) ?? docAbove(ctx.lines, c.line, ctx.family);
  }
  return defs.slice(0, LIMITS.MAX_DEFS_PER_FILE);
}

const lastSegment = (n) => String(n).split(/::|\./).pop();

/** Is a JS `const x = …` (or a Python/Kotlin value) a function? */
function isFnValue(ctx, c) {
  if (c.kind !== "value") return false;
  const lineText = ctx.lines[c.line];
  const at = lineText.indexOf("=", c.nameOff - ctx.lineStarts[c.line] + c.name.length);
  if (at < 0) return false;
  const v = lineText.slice(at + 1).trim();
  if (FN_VALUE.test(v)) return true;
  if (/^(?:async\s*)?(?:\([^()]*(?:\([^()]*\)[^()]*)*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+?)?\s*=>/.test(v)) return true;
  if (/^(?:async\s*)?\($/.test(v)) {
    // parameters on the next lines: an arrow function when `) =>` comes before the statement ends
    for (let k = c.line + 1; k < Math.min(ctx.lines.length, c.line + 30); k++) {
      const t = ctx.codeLines[k];
      if (/\)\s*(?::[^=]+)?=>/.test(t)) return true;
      if (/;\s*$/.test(t)) return false;
    }
  }
  return false;
}

/** Exported or public (flag bit 0), with each language's default when the rule has no opinion. */
function exported(ctx, c) {
  if (c.exp !== null && c.exp !== undefined) return !!c.exp;
  const { lang } = ctx;
  if (lang === "go") return /^[A-Z]/.test(c.name);
  if (lang === "python") return !c.name.startsWith("_");
  if (lang === "dart") return !c.name.startsWith("_");
  if (JS_LIKE.has(lang)) {
    if (c.container) return !c.name.startsWith("#") && !/\b(private|protected)\b/.test(ctx.lines[c.line]);
    return false;
  }
  if (lang === "ruby") return true;
  if (lang === "c" || lang === "cpp") return !c.container || c.container.kind === "struct";
  return false;
}

// ---- 3. the approximate binding filter -------------------------------------------------------------

/**
 * Function-like scopes `{ start, end, names }` (offsets in the code mask) with the names bound in
 * each: parameters, declarators and the other binders of §2.4. A binding belongs to the innermost
 * scope that holds its position.
 */
function localScopes(ctx, cands) {
  const { lang, code, st } = ctx;
  const scopes = [];
  const add = (start, end, params) => { if (end > start) scopes.push({ start, end, names: new Set(params) }); };
  const paramsAfter = (from) => {
    const open = code.indexOf("(", from);
    if (open < 0 || open - from > 400) return [];
    const close = st.parenClose.get(open);
    return close === undefined ? [] : paramNames(code.slice(open + 1, close), lang);
  };
  for (const c of cands) {
    const fnValue = c.kind === "value" && isFnValue(ctx, c);
    if (!c.rule.func && !fnValue) continue;
    const start = c.nameOff;
    const end = c.bodyClose >= 0 ? c.bodyClose : ctx.lineStarts[Math.min(ctx.lines.length - 1, c.end)] + ctx.lines[Math.min(ctx.lines.length - 1, c.end)].length;
    let params = [];
    if (fnValue) {
      const eq = code.indexOf("=", c.nameOff + c.name.length);
      const arrow = code.indexOf("=>", eq);
      const head = code.slice(eq + 1, arrow > 0 ? arrow : eq + 200);
      const single = /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*$/.exec(head);
      params = single ? [single[1]] : paramsAfter(eq);
    } else params = paramsAfter(c.nameOff + c.name.length);
    if (lang === "go" && c.recv) {
      const recv = /^func[ \t]*\([ \t]*([A-Za-z_]\w*)/.exec(code.slice(ctx.lineStarts[c.line]));
      if (recv) params.push(recv[1]);
      // named results: the second parameter group
      const close = st.parenClose.get(code.indexOf("(", c.nameOff));
      if (close !== undefined) { const m = /^\s*\(/.exec(code.slice(close + 1)); if (m) params.push(...paramNames(code.slice(close + 1 + m[0].length, st.parenClose.get(close + m[0].length) ?? close), lang)); }
    }
    add(start, end, params);
  }
  if (JS_LIKE.has(lang)) jsAnonymous(ctx, add);
  if (lang === "python") for (const m of code.matchAll(/\blambda\b([^:\n]*):/g)) add(m.index, ctx.lineStarts[ctx.lineOf(m.index)] + ctx.lines[ctx.lineOf(m.index)].length, paramNames(m[1], lang));
  if (lang === "go") for (const m of code.matchAll(/\bfunc[ \t]*\(/g)) {
    if (ctx.lineStarts[ctx.lineOf(m.index)] === m.index) continue;   // a method declaration, already a scope
    const open = m.index + m[0].length - 1;
    const close = st.parenClose.get(open);
    const brace = close !== undefined ? code.indexOf("{", close) : -1;
    if (brace > 0 && st.braceClose.has(brace)) add(m.index, st.braceClose.get(brace), paramNames(code.slice(open + 1, close), lang));
  }
  if (lang === "rust") for (const m of code.matchAll(/\|([^|\n]*)\|/g)) {
    if (/\|\|/.test(m[0]) && !m[1].trim()) continue;
    const after = m.index + m[0].length;
    const brace = /^\s*\{/.test(code.slice(after, after + 40)) ? code.indexOf("{", after) : -1;
    const end = brace >= 0 && st.braceClose.has(brace) ? st.braceClose.get(brace) : ctx.lineStarts[ctx.lineOf(m.index)] + ctx.lines[ctx.lineOf(m.index)].length;
    add(m.index, end, m[1].split(",").map((p) => p.replace(/:.*/, "").replace(/\bmut\b|[&()]/g, "").trim()).filter((p) => /^[a-z_]\w*$/.test(p)));
  }
  if (lang === "java") for (const m of code.matchAll(/(?:\(([\w\s,]*)\)|\b([a-z_]\w*))\s*->/g)) {
    const names = (m[1] ?? m[2] ?? "").split(",").map((s) => s.trim().split(/\s+/).pop()).filter(Boolean);
    const after = m.index + m[0].length;
    const brace = /^\s*\{/.test(code.slice(after, after + 20)) ? code.indexOf("{", after) : -1;
    add(m.index, brace >= 0 && st.braceClose.has(brace) ? st.braceClose.get(brace) : ctx.lineStarts[ctx.lineOf(m.index)] + ctx.lines[ctx.lineOf(m.index)].length, names);
  }
  scopes.sort((a, b) => a.start - b.start || b.end - a.end);
  const innermost = (off) => {
    let best = null;
    for (const s of scopes) { if (s.start > off) break; if (off <= s.end && (!best || s.end - s.start < best.end - best.start)) best = s; }
    return best;
  };
  for (const [name, off] of bindings(ctx)) { const s = innermost(off); if (s) s.names.add(name); }
  return scopes;
}

/** Arrow functions and anonymous `function (…) {}` as scopes (TS, TSX, JS). */
function jsAnonymous(ctx, add) {
  const { code, st } = ctx;
  for (const m of code.matchAll(/=>/g)) {
    let k = m.index - 1;
    while (k >= 0 && /\s/.test(code[k])) k--;
    let params = [];
    let start = m.index;
    if (code[k] === ")") {
      const open = st.parenOpen.get(k);
      if (open !== undefined) { params = paramNames(code.slice(open + 1, k), "typescript"); start = open; }
    } else if (/[\w$]/.test(code[k] ?? "")) {
      let s = k;
      while (s > 0 && /[\w$]/.test(code[s - 1])) s--;
      const word = code.slice(s, k + 1);
      if (/^[A-Za-z_$]/.test(word)) { params = [word]; start = s; }
    } else {
      // a return type annotation between `)` and `=>`: the last `)` on this line
      const lineStart = ctx.lineStarts[ctx.lineOf(m.index)];
      const close = code.lastIndexOf(")", m.index);
      if (close >= lineStart && st.parenOpen.has(close)) { const open = st.parenOpen.get(close); params = paramNames(code.slice(open + 1, close), "typescript"); start = open; }
    }
    let b = m.index + 2;
    while (b < code.length && /\s/.test(code[b])) b++;
    let end;
    if (code[b] === "{" && st.braceClose.has(b)) end = st.braceClose.get(b);
    else end = exprEnd(ctx, b);
    add(start, end, params);
  }
  // anonymous function expressions (named declarations are candidates already)
  for (const m of code.matchAll(/\bfunction\b[ \t]*\*?[ \t]*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = st.parenClose.get(open);
    if (close === undefined) continue;
    const brace = code.indexOf("{", close);
    if (brace < 0 || !st.braceClose.has(brace)) continue;
    add(m.index, st.braceClose.get(brace), paramNames(code.slice(open + 1, close), "typescript"));
  }
}

/** The end of an expression body that starts at `from`: a closing bracket, `,` or `;` at depth 0. */
function exprEnd(ctx, from) {
  const { code } = ctx;
  let depth = 0;
  const limit = Math.min(code.length, from + 4000);
  for (let i = from; i < limit; i++) {
    const c = code[i];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { if (depth === 0) return i; depth--; }
    else if (depth === 0 && (c === "," || c === ";")) return i;
    else if (depth === 0 && c === "\n") {
      const next = nextCodeLine(ctx, ctx.lineOf(i) + 1);
      if (next !== null && !/^[.?:+\-*/|&]/.test(next)) return i;
    }
  }
  return limit;
}

/** Names a parameter list binds (§2.4): plain, defaulted, typed, rest, destructured. */
export function paramNames(text, lang) {
  const out = [];
  for (let p of splitTopLevel(text)) {
    p = p.trim().replace(/^(?:@[\w.]+(?:\([^)]*\))?\s*)+/, "").replace(/^(?:public|private|protected|readonly|override|final|const|mut|ref|out|in|var|val|let)\s+/g, "").replace(/^\.\.\.|^\*\*?|^&/, "").trim();
    if (!p) continue;
    if (p[0] === "{" || p[0] === "[" || (p[0] === "(" && lang !== "go")) { out.push(...destructured(p)); continue; }
    if (lang === "go") { const t = p.split(/\s+/); out.push(t[0]); continue; }
    if (lang === "java" || lang === "c_sharp" || lang === "kotlin" && !p.includes(":")) {
      const w = p.replace(/=.*$/, "").trim().split(/\s+/);
      out.push(lang === "kotlin" ? w[0] : w[w.length - 1]);
      continue;
    }
    const m = /^([A-Za-z_$][\w$]*)/.exec(p);
    if (m) out.push(m[1]);
  }
  return out.filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
}

function destructured(p) {
  // {a, b: c, d = 1, ...rest} binds a, c, d, rest; [x, y] binds x, y
  const out = [];
  for (const m of p.matchAll(/(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?=[,}\]=)]|$)/g)) {
    const before = p.slice(0, m.index).trimEnd();
    if (before.endsWith(".")) continue;
    out.push(m[1]);
  }
  return out;
}

function splitTopLevel(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const c of s) {
    if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c)) depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** `[name, offset]` for every binder in the file (they are kept only inside a scope). */
function bindings(ctx) {
  const { lang, code, st } = ctx;
  const out = [];
  const push = (n, off) => { if (n && /^[A-Za-z_$][\w$]*$/.test(n)) out.push([n, off]); };
  if (JS_LIKE.has(lang)) {
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) push(m[1], m.index);
    for (const m of code.matchAll(/\b(?:const|let|var)\s*([{[])/g)) {
      const open = m.index + m[0].length - 1;
      const close = m[1] === "{" ? st.braceClose.get(open) : st.parenClose.get(open);
      if (close !== undefined) for (const n of destructured(code.slice(open, close + 1))) push(n, m.index);
    }
    for (const m of code.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) push(m[1], m.index + m[0].length);
    for (const m of code.matchAll(/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/g)) push(m[1], m.index);
  } else if (lang === "python") {
    for (const m of code.matchAll(/^[ \t]+([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)[ \t]*(?::[^=\n]+)?=(?!=)/gm)) for (const n of m[1].split(",")) push(n.trim(), m.index + m[0].indexOf(n.trim()));
    for (const m of code.matchAll(/\bfor[ \t]+\(?([\w, ]+?)\)?[ \t]+in\b/g)) for (const n of m[1].split(",")) push(n.trim(), m.index);
    for (const m of code.matchAll(/\bas[ \t]+([A-Za-z_]\w*)/g)) push(m[1], m.index);
    for (const m of code.matchAll(/^[ \t]+(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z_]\w*)/gm)) push(m[1], m.index);
  } else if (lang === "go") {
    for (const m of code.matchAll(/([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)[ \t]*:=/g)) for (const n of m[1].split(",")) push(n.trim(), m.index);
    for (const m of code.matchAll(/^[ \t]+var[ \t]+([A-Za-z_]\w*)/gm)) push(m[1], m.index);
    for (const m of code.matchAll(/\bfor[ \t]+([A-Za-z_]\w*)(?:[ \t]*,[ \t]*([A-Za-z_]\w*))?[ \t]*:?=[ \t]*range\b/g)) { push(m[1], m.index); push(m[2], m.index); }
  } else if (lang === "rust") {
    for (const m of code.matchAll(/\blet\s+(?:mut\s+)?([a-z_]\w*)/g)) push(m[1], m.index);
    for (const m of code.matchAll(/\blet\s+(?:mut\s+)?\(([^)]*)\)/g)) for (const n of m[1].split(",")) push(n.replace(/\bmut\b|&/g, "").trim(), m.index);
    for (const m of code.matchAll(/\b(?:Some|Ok|Err)\(\s*(?:ref\s+)?(?:mut\s+)?([a-z_]\w*)\s*\)/g)) push(m[1], m.index);
    for (const m of code.matchAll(/\bfor\s+(?:\(([^)]*)\)|([a-z_]\w*))\s+in\b/g)) for (const n of (m[1] ?? m[2]).split(",")) push(n.replace(/\bmut\b|&/g, "").trim(), m.index);
  } else if (lang === "java") {
    for (const m of code.matchAll(/^[ \t]+(?:final[ \t]+)?(?:var|[A-Z][\w<>\[\],.? ]*|int|long|double|float|boolean|char|byte|short)[ \t]+([a-z_]\w*)[ \t]*(?:=|;|:)/gm)) push(m[1], m.index);
    for (const m of code.matchAll(/\bcatch\s*\(\s*[\w.| ]+\s+([a-z_]\w*)\s*\)/g)) push(m[1], m.index);
    for (const m of code.matchAll(/\bfor\s*\(\s*(?:final\s+)?[\w<>\[\],.? ]+\s+([a-z_]\w*)\s*:/g)) push(m[1], m.index);
  }
  return out;
}

// ---- 4. references ---------------------------------------------------------------------------------

const ID_RE = { js: /(?<![\w$])[A-Za-z_$][\w$]*/g, rb: /(?<![\w$@])[A-Za-z_]\w*[?!]?/g, other: /(?<![\w$])[A-Za-z_]\w*/g };

function scanRefs(ctx) {
  const { lang, code, family } = ctx;
  const kw = KEYWORDS[lang] || new Set();
  const defAt = new Set(ctx.defs.map((d) => d.cand.nameOff));
  const spans = ctx.importSpans || [];
  const re = JS_LIKE.has(lang) || lang === "php" ? ID_RE.js : family === "rb" ? ID_RE.rb : ID_RE.other;
  re.lastIndex = 0;
  const found = new Map();
  let si = 0;
  const scopes = ctx.scopes;
  for (const m of code.matchAll(re)) {
    const off = m.index;
    let name = m[0];
    if (lang === "php" && name.startsWith("$")) continue;   // a PHP variable is a local
    if (kw.has(name) || defAt.has(off)) continue;
    while (si < spans.length && spans[si][1] <= off) si++;
    if (si < spans.length && spans[si][0] <= off && off < spans[si][1]) continue;
    const prev = prevChar(code, off);
    let member = false;
    if (prev.c === "." && code[prev.i - 1] !== ".") member = true;
    else if (prev.c === ">" && code[prev.i - 1] === "-") member = true;
    else if (prev.c === ":" && code[prev.i - 1] === ":") member = true;
    else if (prev.c === "#" && JS_LIKE.has(lang)) member = true;
    if (prev.c === "." && code[prev.i - 1] === "." && code[prev.i - 2] === ".") member = false;   // `...spread`
    if (member) {
      const obj = wordBefore(code, prev.c === ":" || prev.c === ">" ? prev.i - 1 : prev.i);
      if (obj && (ctx.nsNames.has(obj) || (lang === "rust" && prev.c === ":" && /^[a-z_]/.test(obj)))) member = false;
    } else if (JS_LIKE.has(lang)) {
      // JSX: a lowercase tag (`<div`) and an attribute name (`className="…"`) are not references
      if ((prev.c === "<" || (prev.c === "/" && code[prev.i - 1] === "<")) && /^[a-z]/.test(name)) continue;
      const after = code[off + name.length];
      if (after === "=" && /["'{]/.test(code[off + name.length + 1] ?? "") && /\s/.test(code[off - 1] ?? "")) continue;
    }
    if (ctx.alias.has(name) && !member) name = ctx.alias.get(name);
    if (JS_LIKE.has(lang) && !member) {
      // an object key (`{ key: value }`) or a property name in a type is not a reference
      const ni = nextIdx(code, off + name.length);
      if (code[ni] === ":" && code[ni + 1] !== ":" && (prev.c === "{" || prev.c === ",")) continue;
    }
    if (!member && scopes.length && boundLocally(scopes, name, off)) continue;
    if (!validRefName(name)) continue;
    const line = ctx.lineOf(off) + 1;
    let e = found.get(name);
    if (!e) {
      if (found.size >= LIMITS.MAX_REF_NAMES_PER_FILE) continue;
      e = { bare: 0, member: 0, lines: [] };
      found.set(name, e);
    }
    if (member) e.member++; else e.bare++;
    if (e.lines.length < LIMITS.MAX_REF_LINES_PER_NAME && e.lines[e.lines.length - 1] !== line) e.lines.push(line);
  }
  return found;
}

function boundLocally(scopes, name, off) {
  for (const s of scopes) {
    if (s.start > off) break;
    if (off <= s.end && s.names.has(name)) return true;
  }
  return false;
}

function prevChar(code, off) {
  let i = off - 1;
  while (i >= 0 && (code[i] === " " || code[i] === "\t" || code[i] === "\n" || code[i] === "\r")) i--;
  return { c: code[i], i };
}
/** The identifier that ends just before offset `end` (exclusive of `end` itself), or null. */
function wordBefore(code, end) {
  let k = end - 1;
  while (k >= 0 && /\s/.test(code[k])) k--;
  let s = k;
  while (s >= 0 && /[\w$]/.test(code[s])) s--;
  const w = code.slice(s + 1, k + 1);
  return /^[A-Za-z_$][\w$]*$/.test(w) ? w : null;
}
const nextIdx = (code, off) => { let i = off; while (i < code.length && /\s/.test(code[i])) i++; return i; };

// ---- the tier-0 entry point ----------------------------------------------------------------------

const SFC_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const pascal = (base) => base.replace(/\.[^.]+$/, "").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join("");

/** `text` with everything outside `ranges` blanked (line breaks kept), so lines still match. */
function keepRanges(text, ranges) {
  const out = text.replace(/[^\n]/g, " ").split("");
  for (const [a, b] of ranges) for (let i = a; i < b; i++) out[i] = text[i];
  return out.join("");
}

/** The parts of `text` outside `blocks` ([start, end) pairs). */
function outside(text, blocks) {
  const out = [];
  let at = 0;
  for (const [a, b] of [...blocks].sort((x, y) => x[0] - y[0])) { if (a > at) out.push([at, a]); at = Math.max(at, b); }
  if (at < text.length) out.push([at, text.length]);
  return out;
}

/** Template tags (`<FooBar`, `<foo-bar`) as component references (§4.2 Vue / Svelte / Astro). */
function templateRefs(text, ranges, refs) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const lineAtOff = (off) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; } return lo + 1; };
  for (const [a, b] of ranges) {
    for (const m of text.slice(a, b).matchAll(/<([A-Z][\w.]*|[a-z][\w]*(?:-[\w]+)+)[\s/>]/g)) {
      const name = m[1].includes("-") ? pascal(m[1]) : m[1].split(".")[0];
      if (!validRefName(name)) continue;
      const line = lineAtOff(a + m.index);
      const e = refs.get(name) || { bare: 0, member: 0, lines: [] };
      e.bare++;
      if (e.lines.length < LIMITS.MAX_REF_LINES_PER_NAME && !e.lines.includes(line)) e.lines.push(line);
      refs.set(name, e);
    }
  }
}

/** Definition objects → FileRecord tuples in line order, parents renumbered. */
function toTuples(defs) {
  const order = defs.map((d, i) => [d, i]).sort((a, b) => a[0].line - b[0].line || a[1] - b[1]);
  const newIndex = new Map(order.map(([, i], k) => [i, k]));
  return order.map(([d]) => [d.name, d.kind, d.line, Math.max(d.line, d.end), d.sig, d.doc ?? null, d.parent >= 0 && newIndex.has(d.parent) ? newIndex.get(d.parent) : -1, d.flags, 0]);
}

/**
 * The FileRecord `r` map (§2.1): name → [count, lines ≤ 20, member], plus `"string"` and the
 * target files for a pinned framework string (engine README, choice 23).
 * >>> CHOICE: `r` has one entry per name, so a name used both bare and as a member is stored as
 * bare (a bare use is an import or a global: it is what links files), with the total count.
 */
function toRefs(found) {
  const out = [];
  for (const [name, e] of found) {
    const row = [e.bare + e.member, e.lines, e.bare > 0 ? 0 : 1];
    if (e.pin) { row.push("string"); if (e.to?.length) row.push(e.to); }
    out.push([name, row]);
  }
  return Object.fromEntries(out.slice(0, LIMITS.MAX_REF_NAMES_PER_FILE));
}

/**
 * Tier 0 for one file of any mapped language.
 * @param {string} text
 * @param {{ rel: string, lang: string, project?: { deps: Set<string>, frappe: object | null } }} o
 * @returns {{ n: number, d: Array, s: Array, r: object, x: { imports: object[], dotted: Array<[string, number]> } }}
 */
export function extractRegex(text, { rel, lang, project = { deps: new Set(), frappe: null } }) {
  const n = text.split("\n").length;
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const empty = { n, d: [], s: [], r: {}, x: { imports: [], dotted: [] } };
  if (lang === "json") {
    const dt = readDoctype(text);
    return dt ? { n, d: toTuples(dt.defs), s: [], r: toRefs(dt.refs), x: { imports: [], dotted: [] } } : empty;
  }
  if (lang === "css" || lang === "scss" || lang === "less") { const t = cssStyles(text); return { ...empty, s: t.rows, r: toRefs(t.refs) }; }
  if (lang === "sass") return { ...empty, s: sassStyles(text).rows };
  if (lang === "html") {
    const t = htmlStyles(text);
    customElements(text, t);
    return { ...empty, s: t.rows, r: toRefs(t.refs) };
  }
  if (lang === "text") {
    const out = { defs: [], refs: new Map(), dotted: [] };
    const lines = text.split("\n");
    applyFrameworks({ lang, rel, text, lines, lineOf: () => 0, lineStarts: [] }, out, project);
    return { ...empty, x: { imports: [], dotted: out.dotted } };
  }
  let code = text;
  let codeLang = lang;
  let template = [];
  const styles = newTable();
  if (lang === "vue" || lang === "svelte") {
    const scripts = [...text.matchAll(SFC_SCRIPT)];
    const ranges = scripts.map((m) => [m.index + m[0].indexOf(">") + 1, m.index + m[0].length - "</script>".length]);
    codeLang = scripts.some((m) => /lang\s*=\s*["']ts["']/.test(m[1])) ? "typescript" : "javascript";
    code = keepRanges(text, ranges);
    const tpl = /<template\b[^>]*>([\s\S]*)<\/template>/i.exec(text);
    if (lang === "vue") template = tpl ? [[tpl.index, tpl.index + tpl[0].length]] : [];
    else template = outside(text, [...scripts, ...text.matchAll(STYLE_BLOCK)].map((m) => [m.index, m.index + m[0].length]));
    for (const m of text.matchAll(STYLE_BLOCK)) cssStyles(keepRanges(text, [[m.index + m[0].indexOf(">") + 1, m.index + m[0].length - 8]]), styles);
  } else if (lang === "astro") {
    const fm = /^---[ \t]*\n([\s\S]*?)\n---/.exec(text);
    codeLang = "typescript";
    code = fm ? keepRanges(text, [[fm.index + 4, fm.index + 4 + fm[1].length]]) : keepRanges(text, []);
    template = [[fm ? fm.index + fm[0].length : 0, text.length]];
    for (const m of text.matchAll(STYLE_BLOCK)) cssStyles(keepRanges(text, [[m.index + m[0].indexOf(">") + 1, m.index + m[0].length - 8]]), styles);
  }
  const ex = extractCode(code, { lang: codeLang, rel });
  ex.ctx.lang = lang === "vue" || lang === "svelte" || lang === "astro" ? lang : codeLang;
  const out = { defs: ex.defs, refs: ex.refs, dotted: [] };
  if (template.length) {
    templateRefs(text, template, out.refs);
    const name = pascal(base);
    const first = lang === "vue" ? text.search(/<(template|script)\b/) : lang === "svelte" ? text.search(/<script\b/) : -1;
    const line = first > 0 ? text.slice(0, first).split("\n").length : 1;
    if (/^[A-Z]/.test(name) && validDefName(name, "component", true)) out.defs.push({ name, kind: "component", line, end: n, parent: -1, flags: FLAG.FRAMEWORK | FLAG.EXPORTED, doc: null, sig: `<${name}> (${base})`, framework: true });
  }
  applyFrameworks(ex.ctx, out, project);
  if (/^tailwind\.config\.(js|cjs|mjs|ts)$/.test(base)) tailwindTokens(text, styles);
  customElements(ex.ctx.nocom, styles);
  return { n, d: toTuples(out.defs), s: styles.rows, r: toRefs(out.refs), x: { imports: ex.imports, dotted: out.dotted } };
}

/** `.sass` (indented syntax): selectors are lines that start with `.` or `#` and hold no `:`. */
function sassStyles(text) {
  const t = newTable();
  text.split("\n").forEach((l, i) => {
    const s = l.trim();
    if (s.startsWith("//")) return;
    if (/^[.#&]/.test(s) && !/:\s/.test(s)) for (const m of s.matchAll(/([.#])(-?[A-Za-z_][\w-]*)/g)) t.add(m[1] + m[2], "selector", i + 1);
    const v = /^(--[A-Za-z_][\w-]*)\s*:/.exec(s);
    if (v) t.add(v[1], "css_var", i + 1);
    const k = /^@keyframes\s+([A-Za-z_-][\w-]*)/.exec(s);
    if (k) t.add(k[1], "keyframes", i + 1);
  });
  return t;
}
