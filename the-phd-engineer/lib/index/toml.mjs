/**
 * A small TOML reader — enough of TOML 1.0 to read what Cargo manifests (and `rust-toolchain.toml`)
 * actually contain: tables, arrays of tables (`[[bin]]`), dotted and quoted keys
 * (`serde.workspace = true`, `[target.'cfg(unix)'.dependencies]`), inline tables, arrays (also
 * multi-line, with comments and a trailing comma), the four string forms, booleans and numbers.
 *
 * >>> WHY hand-written: this package has ZERO npm dependencies on purpose (it is installed on
 * every machine and runs inside Claude Code hooks), and the regex the server used to use
 * (`name = "1.2"` under `[dependencies]`) cannot see `{ workspace = true }`, path or git
 * dependencies, features, or a workspace's members.
 *
 * >>> RESTRICTION: it is a READER for a file the user's own toolchain already accepts, not a
 * validator. It is deliberately lenient where strictness buys nothing here (a repeated key keeps
 * the last value; dates come back as strings) and strict where a wrong guess would corrupt the
 * result (an unterminated string or bracket throws `TomlError` with the line). Callers catch that
 * and skip the one file — an index run must never die on a manifest.
 */

export class TomlError extends Error {
  constructor(message, line) {
    super(`${message} (line ${line})`);
    this.name = "TomlError";
    this.line = line;
  }
}

const BARE_KEY = /[A-Za-z0-9_-]/;

/*
  >>> RESTRICTION (prototype safety): keys come from a file. `table.__proto__ = …` on a plain
  object would re-parent it, so values are DEFINED as own properties and read back only when own.
*/
const own = (t, k) => (Object.prototype.hasOwnProperty.call(t, k) ? t[k] : undefined);
const put = (t, k, v) => { Object.defineProperty(t, k, { value: v, enumerable: true, writable: true, configurable: true }); };
const isTable = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Parse TOML text into plain objects / arrays / strings / numbers / booleans. */
export function parseToml(input) {
  const s = String(input ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const n = s.length;
  let i = 0;

  const line = () => { let l = 1; for (let k = 0; k < i && k < n; k++) if (s[k] === "\n") l++; return l; };
  const fail = (msg) => { throw new TomlError(msg, line()); };

  const skipSpace = () => { while (i < n && (s[i] === " " || s[i] === "\t")) i++; };
  const skipComment = () => { if (s[i] === "#") while (i < n && s[i] !== "\n") i++; };
  /** Whitespace, comments AND newlines — legal between the elements of an array. */
  const skipBlank = () => {
    for (;;) {
      skipSpace();
      if (s[i] === "#") skipComment();
      else if (s[i] === "\n") i++;
      else return;
    }
  };
  const endOfLine = () => {
    skipSpace(); skipComment();
    if (i < n && s[i] !== "\n") fail(`unexpected "${s[i]}" after a value`);
  };

  function basicString() {
    // caller is on the opening quote
    if (s.startsWith('"""', i)) {
      i += 3;
      if (s[i] === "\n") i++;
      let out = "";
      for (;;) {
        if (i >= n) fail("unterminated multi-line string");
        if (s.startsWith('"""', i)) {
          // up to two extra quotes directly before the closing delimiter belong to the text
          let extra = 0;
          while (extra < 2 && s[i + 3 + extra] === '"') extra++;
          out += '"'.repeat(extra);
          i += 3 + extra;
          return out;
        }
        if (s[i] === "\\") {
          // a backslash at the end of a line swallows the newline and the indentation after it
          let j = i + 1;
          while (s[j] === " " || s[j] === "\t") j++;
          if (s[j] === "\n") { i = j; while (i < n && /\s/.test(s[i])) i++; continue; }
          out += escape();
          continue;
        }
        out += s[i++];
      }
    }
    i++;
    let out = "";
    for (;;) {
      if (i >= n || s[i] === "\n") fail("unterminated string");
      if (s[i] === '"') { i++; return out; }
      if (s[i] === "\\") { out += escape(); continue; }
      out += s[i++];
    }
  }

  function escape() {
    const c = s[i + 1];
    i += 2;
    switch (c) {
      case "b": return "\b";
      case "t": return "\t";
      case "n": return "\n";
      case "f": return "\f";
      case "r": return "\r";
      case "e": return "\x1b";
      case '"': return '"';
      case "\\": return "\\";
      case "x": return unicode(2);
      case "u": return unicode(4);
      case "U": return unicode(8);
      default: return fail(`unknown escape \\${c ?? ""}`);
    }
  }
  function unicode(len) {
    const hex = s.slice(i, i + len);
    if (hex.length !== len || !/^[0-9a-fA-F]+$/.test(hex)) fail("bad unicode escape");
    i += len;
    const code = parseInt(hex, 16);
    if (code > 0x10ffff) fail("unicode escape out of range");
    return String.fromCodePoint(code);
  }

  function literalString() {
    if (s.startsWith("'''", i)) {
      i += 3;
      if (s[i] === "\n") i++;
      const end = s.indexOf("'''", i);
      if (end < 0) fail("unterminated multi-line literal string");
      let stop = end;
      // as with basic strings, extra quotes before the delimiter are content
      while (s[stop + 3] === "'" && stop - end < 2) stop++;
      const out = s.slice(i, stop);
      i = stop + 3;
      return out;
    }
    i++;
    const end = s.indexOf("'", i);
    const nl = s.indexOf("\n", i);
    if (end < 0 || (nl >= 0 && nl < end)) fail("unterminated literal string");
    const out = s.slice(i, end);
    i = end + 1;
    return out;
  }

  /** One key segment: bare, "basic" or 'literal'. */
  function keyPart() {
    if (s[i] === '"') return basicString();
    if (s[i] === "'") return literalString();
    const start = i;
    while (i < n && BARE_KEY.test(s[i])) i++;
    if (i === start) fail(`expected a key, found "${s[i] ?? "end of file"}"`);
    return s.slice(start, i);
  }
  /** A possibly dotted key: `a.b."c d"`. */
  function keyPath() {
    const parts = [keyPart()];
    for (;;) {
      skipSpace();
      if (s[i] !== ".") return parts;
      i++; skipSpace();
      parts.push(keyPart());
    }
  }

  function array() {
    i++; // [
    const out = [];
    for (;;) {
      skipBlank();
      if (i >= n) fail("unterminated array");
      if (s[i] === "]") { i++; return out; }
      out.push(value());
      skipBlank();
      if (s[i] === ",") { i++; continue; }
      if (s[i] === "]") { i++; return out; }
      fail("expected , or ] in array");
    }
  }

  function inlineTable() {
    i++; // {
    const out = {};
    for (;;) {
      skipBlank(); // TOML 1.0 keeps an inline table on one line; 1.1 allows newlines — accept both
      if (i >= n) fail("unterminated inline table");
      if (s[i] === "}") { i++; return out; }
      const path = keyPath();
      skipSpace();
      if (s[i] !== "=") fail("expected = in inline table");
      i++; skipSpace();
      assign(out, path, value());
      skipBlank();
      if (s[i] === ",") { i++; continue; }
      if (s[i] === "}") { i++; return out; }
      fail("expected , or } in inline table");
    }
  }

  function scalar() {
    const start = i;
    while (i < n && !/[,\]}\n#]/.test(s[i])) i++;
    const raw = s.slice(start, i).trim();
    if (!raw) fail("expected a value");
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (/^[+-]?(inf|nan)$/.test(raw)) return raw.endsWith("nan") ? NaN : raw.startsWith("-") ? -Infinity : Infinity;
    const plain = raw.replace(/_/g, "");
    if (/^[+-]?\d+$/.test(plain)) return Number(plain);
    if (/^0x[0-9a-fA-F]+$/.test(plain)) return parseInt(plain.slice(2), 16);
    if (/^0o[0-7]+$/.test(plain)) return parseInt(plain.slice(2), 8);
    if (/^0b[01]+$/.test(plain)) return parseInt(plain.slice(2), 2);
    if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(plain)) return Number(plain);
    // dates and times — nothing here needs them as Date objects
    if (/^\d{4}-\d{2}-\d{2}([Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})?)?$/.test(raw) || /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)) return raw;
    return fail(`cannot read the value "${raw.slice(0, 40)}"`);
  }

  function value() {
    const c = s[i];
    if (c === '"') return basicString();
    if (c === "'") return literalString();
    if (c === "[") return array();
    if (c === "{") return inlineTable();
    return scalar();
  }

  /** Walk (creating as needed) to the table a header or dotted key names. Arrays of tables resolve to their LAST element. */
  function descend(table, parts) {
    let cur = table;
    for (const p of parts) {
      let next = own(cur, p);
      if (next === undefined) { next = {}; put(cur, p, next); }
      else if (Array.isArray(next)) {
        const last = next[next.length - 1];
        if (!isTable(last)) fail(`"${p}" is not a table`);
        next = last;
      } else if (!isTable(next)) fail(`"${p}" is already a value, not a table`);
      cur = next;
    }
    return cur;
  }
  function assign(table, path, v) {
    put(descend(table, path.slice(0, -1)), path[path.length - 1], v);
  }

  const root = {};
  let current = root;
  while (i < n) {
    skipBlank();
    if (i >= n) break;
    if (s[i] === "[") {
      const arrayTable = s[i + 1] === "[";
      i += arrayTable ? 2 : 1;
      skipSpace();
      const path = keyPath();
      skipSpace();
      if (arrayTable) {
        if (!s.startsWith("]]", i)) fail("expected ]]");
        i += 2;
        const parent = descend(root, path.slice(0, -1));
        const name = path[path.length - 1];
        let list = own(parent, name);
        if (list === undefined) { list = []; put(parent, name, list); }
        if (!Array.isArray(list)) fail(`"${name}" is not an array of tables`);
        current = {};
        list.push(current);
      } else {
        if (s[i] !== "]") fail("expected ]");
        i++;
        current = descend(root, path);
      }
      endOfLine();
      continue;
    }
    const path = keyPath();
    skipSpace();
    if (s[i] !== "=") fail("expected = after a key");
    i++; skipSpace();
    assign(current, path, value());
    endOfLine();
  }
  return root;
}

/** Parse, or return null — for callers that treat an unreadable manifest as "not there". */
export function tryParseToml(input) {
  try { return parseToml(input); } catch { return null; }
}
