/**
 * Masks over source text for the regex extractor: the same text with comments (and, in the second
 * mask, string and regex-literal contents) replaced by spaces. Lengths and line breaks are kept, so
 * an offset or a line number in a mask is the same in the source.
 *
 * - `nocom`: comments blanked, strings kept. Definition patterns and framework rules read this:
 *   a `function f` inside a comment is not a definition, a route path inside a string is data.
 * - `code`: comments AND literal contents blanked (the quote characters stay). Identifier scans and
 *   bracket matching read this: a word inside a string is not a reference, a `{` inside a string
 *   opens nothing.
 *
 * >>> WHY a scanner and not regexes: a `//` inside a string, a `"` inside a regex literal
 * (`/"/g`), a `'` that is a Rust lifetime, a `${…}` inside a template literal: each one breaks a
 * regex-only masker and shifts every brace after it.
 * >>> RESTRICTION: one pass, O(n), no backtracking; unterminated literals end at the end of the
 * line (or of the file for block forms), so hostile input cannot make it loop.
 */

const JS_LIKE = new Set(["typescript", "tsx", "javascript", "vue", "svelte", "astro"]);
// a `/` after one of these (or at the start) begins a regex literal, not a division
const REGEX_AFTER = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const REGEX_KEYWORDS = /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await|instanceof)$/;

/**
 * @param {string} src
 * @param {string} lang
 * @param {string} family "c" | "py" | "rb" | "php"
 * @returns {{ nocom: string, code: string }}
 */
export function maskSource(src, lang, family) {
  const n = src.length;
  // split("") indexes by UTF-16 unit, the unit every offset here counts in
  const a = src.split("");
  const b = src.split("");
  const blank = (arr, from, to) => { for (let i = from; i < to && i < n; i++) if (arr[i] !== "\n") arr[i] = " "; };
  const jsLike = JS_LIKE.has(lang);
  const hashComment = family === "py" || family === "rb" || family === "php";
  const slashComment = family === "c" || family === "php";
  let i = 0;
  let lastSig = "";      // last significant code character, for the regex-literal rule
  let lastWord = "";
  // template literal nesting: each entry is the brace depth at which a `${` returns to the template
  const tmpl = [];
  let brace = 0;

  const lineEnd = (k) => { const e = src.indexOf("\n", k); return e < 0 ? n : e; };

  /** A quoted literal from `start` (the opening quote at `q`); returns the index after it. */
  const quoted = (start, quote, multiline, escapes = true) => {
    let k = start + quote.length;
    while (k < n) {
      const c = src[k];
      if (escapes && c === "\\") { k += 2; continue; }
      if (!multiline && c === "\n") return k;
      if (src.startsWith(quote, k)) return k + quote.length;
      k++;
    }
    return n;
  };

  /** A template literal's text part from `k` (inside the backticks); stops at "`" or "${". */
  const templateText = (k) => {
    while (k < n) {
      const c = src[k];
      if (c === "\\") { k += 2; continue; }
      if (c === "`") return { end: k + 1, open: false };
      if (c === "$" && src[k + 1] === "{") return { end: k + 2, open: true };
      k++;
    }
    return { end: n, open: false };
  };

  while (i < n) {
    const c = src[i];
    // ---- comments
    if (slashComment && c === "/" && src[i + 1] === "/") { const e = lineEnd(i); blank(a, i, e); blank(b, i, e); i = e; continue; }
    if (slashComment && c === "/" && src[i + 1] === "*") {
      let e = src.indexOf("*/", i + 2);
      e = e < 0 ? n : e + 2;
      blank(a, i, e); blank(b, i, e); i = e; continue;
    }
    if (hashComment && c === "#" && !(family === "php" && src[i + 1] === "[") && !(family === "rb" && src[i + 1] === "{")) {
      const e = lineEnd(i); blank(a, i, e); blank(b, i, e); i = e; continue;
    }
    if (family === "rb" && c === "=" && src.startsWith("=begin", i) && (i === 0 || src[i - 1] === "\n")) {
      let e = src.indexOf("\n=end", i);
      e = e < 0 ? n : lineEnd(e + 1);
      blank(a, i, e); blank(b, i, e); i = e; continue;
    }
    // ---- template literals (JS-like): text parts are literal, `${…}` parts are code
    if (jsLike && c === "`") {
      const t = templateText(i + 1);
      blank(b, i + 1, t.end - 1);   // the `$` of `${` too: it is not a name
      if (t.open) tmpl.push(brace);
      i = t.end; lastSig = "x"; continue;
    }
    if (jsLike && c === "}" && tmpl.length && tmpl[tmpl.length - 1] === brace) {
      tmpl.pop();
      const t = templateText(i + 1);
      blank(b, i + 1, t.end - 1);   // the `$` of `${` too: it is not a name
      if (t.open) tmpl.push(brace);
      i = t.end; lastSig = "x"; continue;
    }
    // ---- strings
    if (family === "py" && (c === '"' || c === "'" || (/[rRbBuUfF]/.test(c) && /^[rRbBuUfF]{1,2}["']/.test(src.slice(i, i + 3)) && !/[\w]/.test(src[i - 1] ?? "")))) {
      let k = i;
      while (src[k] !== '"' && src[k] !== "'") k++;
      const q = src.startsWith(src[k].repeat(3), k) ? src[k].repeat(3) : src[k];
      // a backslash before the quote never ends the literal, raw or not
      const e = quoted(k, q, q.length === 3, true);
      blank(b, k + q.length, Math.max(k + q.length, e - q.length));
      i = e; lastSig = "x"; continue;
    }
    if (c === '"' || (c === "'" && family !== "py")) {
      if (c === "'" && lang === "rust") {
        const m = /^'(?:\\.[^']{0,8}|[^\\'\n])'/.exec(src.slice(i, i + 12));
        if (!m) { i++; continue; }   // a lifetime (`'a`), not a char literal
        blank(b, i + 1, i + m[0].length - 1);
        i += m[0].length; lastSig = "x"; continue;
      }
      if (c === "'" && lang === "swift") { i++; continue; }
      const triple = c === '"' && src.startsWith('"""', i) && (lang === "kotlin" || lang === "swift" || lang === "dart" || lang === "java" || lang === "c_sharp");
      const tripleSingle = c === "'" && src.startsWith("'''", i) && lang === "dart";
      const verbatim = lang === "c_sharp" && src[i - 1] === "@";
      const q = triple ? '"""' : tripleSingle ? "'''" : c;
      const e = verbatim ? quotedVerbatim(src, i) : quoted(i, q, q.length === 3 || family === "rb" || family === "php", true);
      blank(b, i + q.length, Math.max(i + q.length, e - q.length));
      i = e; lastSig = "x"; continue;
    }
    if (c === "`" && (lang === "go" || family === "rb" || family === "php")) {
      const e = quoted(i, "`", true, lang !== "go");
      blank(b, i + 1, Math.max(i + 1, e - 1));
      i = e; lastSig = "x"; continue;
    }
    if (lang === "rust" && c === "r" && /^r#*"/.test(src.slice(i, i + 8)) && !/[\w]/.test(src[i - 1] ?? "")) {
      const hashes = /^r(#*)"/.exec(src.slice(i, i + 8))[1];
      const close = '"' + hashes;
      let e = src.indexOf(close, i + 2 + hashes.length);
      e = e < 0 ? n : e + close.length;
      blank(b, i + 2 + hashes.length, e - close.length);
      i = e; lastSig = "x"; continue;
    }
    // ---- regex literals (JS-like)
    if (jsLike && c === "/" && (lastSig === "" || REGEX_AFTER.has(lastSig) || REGEX_KEYWORDS.test(lastWord))) {
      let k = i + 1;
      let cls = false;
      let ok = false;
      while (k < n && src[k] !== "\n") {
        const ch = src[k];
        if (ch === "\\") { k += 2; continue; }
        if (ch === "[") cls = true;
        else if (ch === "]") cls = false;
        else if (ch === "/" && !cls) { ok = true; break; }
        k++;
      }
      if (ok) {
        blank(b, i + 1, k);
        k++;
        while (k < n && /[a-z]/i.test(src[k])) k++;
        i = k; lastSig = "x"; lastWord = ""; continue;
      }
    }
    // ---- code
    if (c === "{") brace++;
    else if (c === "}") brace = Math.max(0, brace - 1);
    if (!/\s/.test(c)) {
      if (/[\w$]/.test(c)) {
        let k = i;
        while (k < n && /[\w$]/.test(src[k])) k++;
        lastWord = src.slice(i, k);
        lastSig = "x";
        i = k;
        continue;
      }
      lastSig = c;
      lastWord = "";
    }
    i++;
  }
  return { nocom: a.join(""), code: b.join("") };
}

/** A C# verbatim string `@"…"` (`""` is an escaped quote); returns the index after it. */
function quotedVerbatim(src, i) {
  let k = i + 1;
  while (k < src.length) {
    if (src[k] === '"') {
      if (src[k + 1] === '"') { k += 2; continue; }
      return k + 1;
    }
    k++;
  }
  return src.length;
}
