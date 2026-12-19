/**
 * gitignore syntax (§8.3): `.phdignore` at the scope root always, and the root `.gitignore` when the
 * scope is not a git work tree (inside one, `git ls-files --exclude-standard` already applied git's
 * own rules, nested files included).
 *
 * Supported, as git documents it: blank lines and `#` comments; `\#` and `\!`; trailing spaces
 * dropped unless escaped; `!` re-includes; a trailing `/` matches folders only; a `/` at the start
 * or in the middle anchors the pattern to the root, otherwise it matches at any depth; `*` and `?`
 * never match `/`; `[...]` classes (`[!...]` negated); a double star as a leading folder part,
 * a trailing one (everything inside), or an inner one (zero or more folders).
 * >>> RULE (git's): a file under an excluded folder stays excluded, whatever a later `!` says about
 * the file itself. That is what `ignores()` checks: every parent folder first, then the path.
 * >>> RESTRICTION: patterns come from a file in the repository, so each one is compiled to a
 * regular expression with no backtracking traps (a star becomes "any run without a slash", a
 * double star one optional run of folders), and at most 2,000 patterns of at most 1,000
 * characters are read.
 */

const MAX_PATTERNS = 2000;
const MAX_PATTERN = 1000;

function classOf(p, i) {
  // p[i] === "["; returns [source, next index] or null when unterminated (then "[" is literal)
  let j = i + 1;
  let neg = false;
  if (p[j] === "!" || p[j] === "^") { neg = true; j++; }
  let body = "";
  if (p[j] === "]") { body += "\\]"; j++; }
  for (; j < p.length && p[j] !== "]"; j++) {
    const c = p[j];
    if (c === "\\" && j + 1 < p.length) { body += "\\" + p[++j]; continue; }
    if (c === "/") return null;
    body += /[\^\\\]]/.test(c) ? "\\" + c : c;
  }
  if (j >= p.length) return null;
  return [`[${neg ? "^/" : ""}${body}]`, j + 1];
}

/** One gitignore glob (without `!` or the trailing `/`) → a regex source matching a whole path. */
function globSource(glob) {
  let p = glob;
  const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  let src = "";
  let i = 0;
  if (p.startsWith("**/")) { src += "(?:.*/)?"; i = 3; }
  for (; i < p.length; i++) {
    const c = p[i];
    if (c === "\\" && i + 1 < p.length) { src += escapeChar(p[++i]); continue; }
    if (c === "*") {
      if (p[i + 1] === "*") {
        const atSlashBefore = i === 0 || p[i - 1] === "/";
        if (atSlashBefore && p[i + 2] === "/") { src += "(?:.*/)?"; i += 2; continue; }
        if (atSlashBefore && i + 2 === p.length) { src += ".*"; i += 1; continue; }
        // `**` elsewhere is an ordinary `*`
        src += "[^/]*"; i += 1; continue;
      }
      src += "[^/]*";
      continue;
    }
    if (c === "?") { src += "[^/]"; continue; }
    if (c === "[") {
      const k = classOf(p, i);
      if (k) { src += k[0]; i = k[1] - 1; continue; }
    }
    src += escapeChar(c);
  }
  return (anchored ? "^" : "^(?:.*/)?") + src + "$";
}
const escapeChar = (c) => (/[.*+?^${}()|[\]\\/]/.test(c) ? "\\" + c : c);

/**
 * Compile gitignore text.
 * @param {string} text
 * @returns {{ rules: number, ignores: (rel: string, isDir?: boolean) => boolean }}
 */
export function compileIgnore(text) {
  const rules = [];
  for (let raw of String(text ?? "").split(/\r?\n/).slice(0, 20_000)) {
    if (rules.length >= MAX_PATTERNS) break;
    if (raw.length > MAX_PATTERN || !raw || raw.startsWith("#")) continue;
    // trailing spaces are dropped unless escaped with a backslash
    raw = raw.replace(/(?<!\\)\s+$/, "");
    if (!raw) continue;
    let negate = false;
    if (raw.startsWith("!")) { negate = true; raw = raw.slice(1); }
    else if (raw.startsWith("\\!") || raw.startsWith("\\#")) raw = raw.slice(1);
    let dirOnly = false;
    if (raw.endsWith("/") && !raw.endsWith("\\/")) { dirOnly = true; raw = raw.slice(0, -1); }
    if (!raw) continue;
    try { rules.push({ re: new RegExp(globSource(raw)), negate, dirOnly }); } catch { /* a pattern that does not compile matches nothing */ }
  }
  const match = (rel, isDir) => {
    let out = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) out = !r.negate;
    return out;
  };
  return {
    rules: rules.length,
    ignores(rel, isDir = false) {
      if (!rules.length) return false;
      const parts = rel.split("/");
      for (let k = 1; k < parts.length; k++) if (match(parts.slice(0, k).join("/"), true)) return true;
      return match(rel, isDir);
    },
  };
}

/** Nothing is ignored. */
export const NO_IGNORE = Object.freeze({ rules: 0, ignores: () => false });
