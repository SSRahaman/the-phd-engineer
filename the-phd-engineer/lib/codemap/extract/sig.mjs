/**
 * Signature lines and first doc lines (§2.3), shared by every extractor.
 *
 * `sig` is the source line holding the name, trimmed, with three cuts that keep code out of it
 * (§15.1: bodies, constant values and literals never leave the machine):
 *   1. the body cut: a body that starts on the line is cut at its start (the first `{` after the
 *      parameter list, a top-level `=>`, Python's header `:`, a Kotlin `= expression`);
 *   2. the value cut for constants, variables, fields and properties: before the first top-level
 *      ` = ` (or Go `:=`), unless the value starts a function, an arrow function or a class, in
 *      which case the body cut applies instead;
 *   3. every string or template literal becomes `"…"` (`scrubLiterals`; short non-secret literals
 *      inside a type definition stay).
 * Then at most 180 characters. Any cut sets flag bit 3 (`trimmed`).
 * `doc` is the first non-empty line of the comment block directly above (no blank line between;
 * decorator and annotation lines skipped) or of a Python docstring, markers stripped, scrubbed
 * (`scrubProse`) and at most 160 characters.
 */
import { LIMITS, scrubLiterals, scrubProse } from "../engine/index.mjs";

const VALUE_KINDS = new Set(["constant", "variable", "field", "property", "config"]);
const OPEN = "([{";
const CLOSE = ")]}";

/** Positions in `s` at bracket depth 0, outside quotes, as a callback; stops when it returns true. */
function scanTop(s, fn) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (OPEN.includes(c)) { if (depth === 0 && fn(i, c, depth)) return i; depth++; continue; }
    if (CLOSE.includes(c)) { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && fn(i, c, depth)) return i;
  }
  return -1;
}

const FUNCTION_VALUE = /^(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>|class\b|new\s+class\b|<[A-Za-z])/;

/** The body cut (rule 1). Returns the index to cut at, or -1. */
function bodyAt(line, lang, nameAt) {
  if (lang === "python") {
    // the `:` that closes a def/class header (not `:=`, not one inside brackets)
    return scanTop(line, (i, c) => i > nameAt && c === ":" && line[i + 1] !== "=");
  }
  if (lang === "ruby") return scanTop(line, (i, c) => i > nameAt && c === ";");
  let seenParen = false;
  return scanTop(line, (i, c) => {
    if (i <= nameAt) return false;
    if (c === "(") { seenParen = true; return false; }
    if (c === "{") return true;
    if (c === "=" && line[i + 1] === ">") return true;
    // Kotlin and Swift expression bodies (`fun f() = …`), after the parameter list
    return c === "=" && seenParen && (lang === "kotlin" || lang === "swift") && line[i + 1] !== "=" && !"!<>".includes(line[i - 1]);
  });
}

/** The value cut (rule 2): index of a top-level ` = ` / `:=`, or -1. */
function valueAt(line, nameAt) {
  return scanTop(line, (i, c) => {
    if (i <= nameAt) return false;
    if (c === ":" && line[i + 1] === "=") return true;
    if (c !== "=") return false;
    const prev = line[i - 1], next = line[i + 1];
    return next !== "=" && next !== ">" && prev !== "=" && prev !== "!" && prev !== "<" && prev !== ">" && prev !== "+" && prev !== "-" && prev !== "*" && prev !== "/" && prev !== "|" && prev !== "&" && prev !== "?" && prev !== "%";
  });
}

/**
 * The stored signature of a definition.
 * @param {string} rawLine the source line holding the name
 * @param {{ kind: string, lang: string, name: string }} d
 * @returns {{ sig: string, trimmed: boolean }}
 */
export function makeSig(rawLine, { kind, lang, name }) {
  let line = String(rawLine ?? "").replace(/\t/g, " ").trim();
  let trimmed = false;
  const nameAt = Math.max(0, line.indexOf(name));
  const cutAt = (at) => {
    if (at < 0) return;
    if (line.slice(at).trim()) trimmed = true;
    line = line.slice(0, at).trimEnd();
  };
  if (VALUE_KINDS.has(kind)) {
    const v = valueAt(line, nameAt + name.length - 1);
    if (v >= 0) {
      const value = line.slice(v + (line[v] === ":" ? 2 : 1)).trim();
      if (FUNCTION_VALUE.test(value)) cutAt(bodyAt(line, lang, nameAt));
      else cutAt(v);
    } else cutAt(bodyAt(line, lang, nameAt));
  } else cutAt(bodyAt(line, lang, nameAt));
  let sig = scrubLiterals(line, kind, lang);
  if (sig.length > LIMITS.MAX_SIG) { sig = sig.slice(0, LIMITS.MAX_SIG - 1) + "…"; trimmed = true; }
  return { sig, trimmed };
}

// ---- doc lines ---------------------------------------------------------------------------------

const DECORATOR = /^\s*(?:@[\w.$]+(?:\s*\(.*\)?)?\s*$|@[\w.$]+\s*\(|#\[|\[[A-Z][\w.]*(?:\(.*\))?\]\s*$)/;
const DIRECTIVE = /^(?:eslint|@ts-|prettier-ignore|istanbul|noqa|type:\s*ignore|pylint|#region|#endregion|region\b|endregion\b|NOLINT|clang-format|swiftlint|ignore:)/i;

/** A comment line's text without its marker, or null when the line is not a line comment. */
function lineComment(t, family) {
  const s = t.trim();
  if (family === "py" || family === "rb") return s.startsWith("#") && !s.startsWith("#!") ? s.replace(/^#+\s?/, "") : null;
  if (s.startsWith("//")) return s.replace(/^\/\/+!?\s?/, "");
  if (family === "php" && s.startsWith("#") && !s.startsWith("#[")) return s.replace(/^#+\s?/, "");
  if (s.startsWith("--") && family === "sql") return s.replace(/^--+\s?/, "");
  return null;
}

/** Clean one candidate doc line, or null when it carries nothing (a tag, a directive, a rule). */
function docText(t) {
  let s = t.replace(/^\s*\*+\s?/, "").replace(/\*+\/\s*$/, "").replace(/^\/\*+\s?/, "").trim();
  if (!s || /^[-=*_#~/\\]{3,}$/.test(s) || s.startsWith("@") || DIRECTIVE.test(s)) return null;
  s = s.replace(/\s+/g, " ");
  s = scrubProse(s);
  return s.length > LIMITS.MAX_DOC ? s.slice(0, LIMITS.MAX_DOC - 1) + "…" : s;
}

/**
 * The first doc line of the comment block directly above line `idx` (0-based), or null.
 * @param {string[]} lines raw source lines
 * @param {number} idx the definition's line (0-based)
 * @param {string} family "c" | "py" | "rb" | "php"
 */
export function docAbove(lines, idx, family) {
  let i = idx - 1;
  while (i >= 0 && DECORATOR.test(lines[i]) && !/^\s*\/\//.test(lines[i])) i--;
  if (i < 0) return null;
  const t = lines[i].trim();
  if (!t) return null;
  if (family !== "py" && family !== "rb" && t.endsWith("*/")) {
    let j = i;
    // the line that opens the block (`/*` text inside it, such as a glob in backticks, is not it)
    while (j >= 0 && !(j === i ? /\/\*/ : /^\s*\/\*/).test(lines[j])) j--;
    if (j < 0 || i - j > 200) return null;
    for (let k = j; k <= i; k++) {
      const d = docText(k === j ? lines[k].slice(lines[k].indexOf("/*")) : lines[k]);
      if (d) return d;
    }
    return null;
  }
  if (lineComment(t, family) === null) return null;
  let j = i;
  while (j > 0 && i - j < 200 && lineComment(lines[j - 1], family) !== null) j--;
  for (let k = j; k <= i; k++) {
    const d = docText(lineComment(lines[k], family) ?? "");
    if (d) return d;
  }
  return null;
}

/**
 * A Python docstring's first line: the first statement after the header that ends on line
 * `headerEnd` (0-based) when it is a string literal.
 */
export function pyDocstring(lines, headerEnd) {
  let i = headerEnd + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return null;
  const m = lines[i].trim().match(/^[rRuUbB]{0,2}("""|'''|"|')(.*)$/);
  if (!m) return null;
  const quote = m[1];
  let rest = m[2];
  const endAt = rest.indexOf(quote);
  if (endAt >= 0) return docText(rest.slice(0, endAt));
  if (quote.length === 1) return null;
  if (docText(rest)) return docText(rest);
  for (let k = i + 1; k < Math.min(lines.length, i + 50); k++) {
    const t = lines[k];
    const e = t.indexOf(quote);
    const d = docText(e >= 0 ? t.slice(0, e) : t);
    if (d) return d;
    if (e >= 0) return null;
  }
  return null;
}
