/**
 * Names, paths and prompt candidates (§12.6, §15.3): what may become a name in the map, what may
 * be printed into a hook, and which words of a prompt are worth looking up.
 *
 * >>> RESTRICTION: this file imports NOTHING. The web hook (`templates/cloud-hook.mjs`, CM3)
 * copies the block between the `@inline` markers into a committed script that has no package to
 * import from, and the design caps that block at 150 lines (§12.5). Keep it import-free and small;
 * `test/codemap-engine.test.mjs` counts its lines.
 */

/* @inline begin */
/**
 * The token shapes of §15.2. Each is anchored on the left with `(?<![A-Za-z0-9_-])`, so CSS and
 * identifier text such as `task-list-item-checkbox-wrapper` (which contains `sk-` and 26 more
 * characters) is not taken for a key.
 */
const L = "(?<![A-Za-z0-9_-])";
export const TOKEN_SHAPES = [
  "AKIA[0-9A-Z]{16}", "ASIA[0-9A-Z]{16}", "gh[pousr]_[A-Za-z0-9]{20,}", "github_pat_\\w{20,}", "glpat-[\\w-]{20,}",
  "xox[abprs]-[\\w-]{10,}", "sk-[A-Za-z0-9_-]{20,}", "sk-ant-[\\w-]{20,}", "AIza[0-9A-Za-z_-]{35}", "ya29\\.[\\w-]{20,}",
  "npm_[A-Za-z0-9]{36}", "SG\\.[\\w-]{16,}\\.[\\w-]{16,}", "hf_[A-Za-z0-9]{30,}", "-----BEGIN [A-Z ]*PRIVATE KEY-----",
  "eyJ[\\w-]{10,}\\.[\\w-]{10,}\\.[\\w-]{10,}", "\\w+://[^/\\s:@]+:[^/\\s@]+@",
].map((s) => new RegExp(L + s));

/** True when `s` holds a known credential shape anywhere. The only test applied to names (§15.2). */
export const looksTokenShaped = (s) => TOKEN_SHAPES.some((re) => re.test(String(s)));

const RUN = /[A-Za-z0-9+/=_-]{20,}/g;
/** Bits per character of `s` (Shannon). */
export function entropy(s) {
  const n = new Map();
  for (const ch of s) n.set(ch, (n.get(ch) || 0) + 1);
  let h = 0;
  for (const c of n.values()) { const p = c / s.length; h -= p * Math.log2(p); }
  return h;
}
const classes = (s) => [/[a-z]/, /[A-Z]/, /[0-9]/, /[+/=_-]/].filter((re) => re.test(s)).length;
/** A run of ≥ 20 chars of `[A-Za-z0-9+/=_-]` with ≥ 3.5 bits/char and ≥ 3 character classes. */
export const isHighEntropyRun = (run) => run.length >= 20 && classes(run) >= 3 && entropy(run) >= 3.5;
/**
 * The entropy rule of §15.2: true when `s` holds such a run. Applied only to prose and literal
 * contents (doc lines, headings, kept type literals, prompt candidates) — NEVER to names: ordinary
 * identifiers such as `getUserAccountSettingsById_v2` pass it.
 */
export const hasHighEntropyRun = (s) => (String(s).match(RUN) || []).some(isHighEntropyRun);

const PATH_RE = /(?:^|[\s"'(])((?:[\w@.+\[\]()-]+\/)+[\w@.+\[\]()-]+|[\w@+-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|kts|swift|dart|php|rb|cs|cpp|cc|cxx|hpp|h|c|vue|svelte|css|scss|html|json))(?::(\d+))?/g;
const IDENT_RE = /\b[A-Za-z_$][A-Za-z0-9_$]{2,}(?:(?:\.|::|#)[A-Za-z_$][A-Za-z0-9_$]*)*\b/g;
const TICK_RE = /`([^`\n]{2,120})`/g;

/**
 * Words of 8+ letters that are common English or a keyword of a §4.1 language. Only the length ≥ 8
 * rule consults this list, so shorter words could never change an answer and are left out.
 */
export const STOPWORDS = new Set(("absolutely abstract accepted according achieved actually addition additional adjusted advanced affected afterward agreement allowing alongside " +
  "alternative although analysis announce annoying anything anywhere apparently application approach appropriate argument arguments assembly " +
  "associatedtype attached attempts autoclosure automatic automatically available background basically beautiful becoming beginning behavior behaviour " +
  "benefits breaking brilliant browsers building business calendar callback candidate capacity carefully category certainly challenge changing character " +
  "characters checking children cleaning combined comments commonly compared complete completed completely complexity computed computer concerns " +
  "condition configure confirmed confused confusing connected connection consider consistent constant constantly constexpr constructor contains contents " +
  "continue continued contract controls convenience converted correctly creating critical currently customer customers dangerous database decision " +
  "decltype deferred definitely definition delegate delivered delivery depending describe description designed detailed determine developer different " +
  "difficult directly directory disabled discover discussed displayed distance document documentation documents download duplicate dynamic_cast " +
  "effective efficient elements elsewhere employee entirely enumerate environment especially essentially eventually everybody everyone everything " +
  "everywhere evidence examples excellent exception executed existing expected experience explained explicit exported extension external extremely " +
  "failures fallthrough familiar favorite features feedback fileprivate finished followed following formatted frequently friendly function functions " +
  "generally generate generated generics guidance handling happened happening hardware honestly hopefully horizontal identify immediately implement " +
  "implemented implements important improved improvement included includes including incorrect increase indicate indirect individual industry infinite " +
  "information inherits initialize initially installed instance instanceof instructions interested interesting interface internal involved keyboard " +
  "language languages learning literally location maintain makefile material meanwhile mentioned messages metadata middleware migration mistakes " +
  "modified multiple mutating namespace necessary noexcept nonisolated nonlocal nonmutating normally notebook numerous obviously occasionally official " +
  "operation operator optional original otherwise outdated override overview packages parameter parameters particular passwords perfectly performance " +
  "personal personally pictures platform pointers position possible possibly practice precedencegroup preferred prepared previous previously priority " +
  "probably problems procedure produced products progress projects properly property protected protocol provided provides purposes question questions " +
  "randomly readonly reasonable received receives recently recommend redirect reference regarding register reinterpret_cast relationship relevant " +
  "remember removing repeated replaced reported repository requested required requires research resource response returned reviewed scenario sections " +
  "security selected sentence separate sequence seriously services settings shortcut should_not situation slightly software solution something sometimes " +
  "somewhere specific standard starting statement statements static_assert static_cast straight strategy strictfp strongly structure struggling " +
  "submitted subscript successful successfully suddenly suggested suggestions superclass supported supposed surprised switched synchronized template " +
  "templates terminal terrible thank_you therefore thinking thousand thousands thread_local throughout together tomorrow transient typealias typename " +
  "understand unexpected unfortunately unsafe_cast unsigned updating username validation variable variables versions vertical volatile whatever whenever " +
  "wildcard wondering workaround workflow yesterday yourself").split(" "));

const PASCAL2 = /^[A-Z](?=.*[a-z])(?:.*[A-Z])/;
/** §12.6 "specific": what a bare identifier must be to count as a lookup candidate. */
export function isSpecificWord(w, ticked) {
  if (ticked) return true;
  if (/[a-z][A-Z]/.test(w)) return true;
  if (/[^_]_[^_]/.test(w)) return true;
  if (PASCAL2.test(w)) return true;
  if (/\.|::|#/.test(w)) return true;
  return w.length >= 8 && !STOPWORDS.has(w.toLowerCase());
}

const blank = (s, from, to) => s.slice(0, from) + " ".repeat(to - from) + s.slice(to);
const depthAt = (s) => [...s].reduce((d, c) => d + (c === "(" ? 1 : c === ")" ? -1 : 0), 0);
/** "(src/a.ts)" → "src/a.ts" and "src/a.ts)" → "src/a.ts"; a `(group)` folder keeps its parentheses. */
function unwrap(p) {
  let s = p;
  if (s.startsWith("(") && s.endsWith(")") && depthAt(s.slice(0, -1)) > 0 && ![...s.slice(1, -1)].some((_, i, a) => depthAt(a.slice(0, i + 1).join("")) < 0)) s = s.slice(1, -1);
  while (s.endsWith(")") && depthAt(s) < 0) s = s.slice(0, -1);
  return s;
}

/**
 * The paths and identifiers of a prompt worth looking up, at most 20, in first-seen order (§12.6).
 * Each is `{ kind: "path" | "name", text, line, ticked }`; `text` is what the web hook sends as a
 * `q` value (`src/a.ts:42` keeps its line).
 * Two choices on top of the exact regexes (README.md, "Choices"): a path's trailing full stops are
 * dropped ("see src/a.ts." names src/a.ts), and the text a path matched is blanked before the
 * identifier scan, so `src/lib/api.ts` does not also yield the name `api.ts`.
 */
export function promptCandidates(prompt) {
  const found = [];
  const scan = (text, offset, ticked) => {
    let rest = text;
    for (const m of text.matchAll(PATH_RE)) {
      const at = m.index + m[0].length - m[1].length - (m[2] ? m[2].length + 1 : 0);
      let raw = m[1];
      let line = m[2];
      let end = m.index + m[0].length;
      // the regex lists `ts` before `tsx` (and `js` before `jsx` / `json`): finish the word
      const more = m[2] ? null : text.slice(end).match(/^\w+(?::(\d+))?/);
      if (more) { raw += more[0].replace(/:\d+$/, ""); line = more[1]; end += more[0].length; }
      const p = unwrap(raw.replace(/\.+$/, ""));
      if (p) found.push({ at: offset + at, kind: "path", text: line ? `${p}:${line}` : p, path: p, line: line ? Number(line) : null, ticked });
      rest = blank(rest, m.index, end);
    }
    for (const m of rest.matchAll(IDENT_RE)) {
      if (isSpecificWord(m[0], ticked)) found.push({ at: offset + m.index, kind: "name", text: m[0], path: null, line: null, ticked });
    }
  };
  const s = String(prompt ?? "");
  let plain = s;
  for (const m of s.matchAll(TICK_RE)) {
    scan(m[1], m.index + 1, true);
    plain = blank(plain, m.index, m.index + m[0].length);
  }
  scan(plain, 0, false);
  found.sort((a, b) => a.at - b.at);
  const seen = new Set();
  const out = [];
  for (const c of found) {
    if (seen.has(c.text)) continue;
    seen.add(c.text);
    out.push({ kind: c.kind, text: c.text, path: c.path, line: c.line, ticked: c.ticked });
    if (out.length === 20) break;
  }
  return out;
}
/* @inline end */

/** Read one `q` value the web hook sent back into a candidate (the server's side of §12.5). */
export function parseCandidate(q) {
  const [c] = promptCandidates("`" + String(q).slice(0, 120) + "`");
  return c || null;
}

// ---- names and paths (§15.3) -----------------------------------------------------------------

const NAME_CHARS = "\\p{L}\\p{N}_$.:#@!?<>=+\\-*/%&|^~\\[\\]";
/** Every name from tags (§15.3; frozen). */
export const CODE_NAME_RE = new RegExp(`^[\\p{L}\\p{N}_$][${NAME_CHARS}]{0,199}$`, "u");
/** Framework-derived names: single inner spaces allowed (§4.2, §15.3; frozen). */
export const FW_NAME_RE = /^(?=.{1,200}$)[\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~\[\]{}()]+(?: [\p{L}\p{N}_$.:#@!?<>=+\-*/%&|^~\[\]{}()]+){0,7}$/u;
/**
 * Style names (§2.7): the code charset, optionally after `--`, `.` or `#`, so `--color-brand`,
 * `.btn:hover` and `#main` are names. §15.3 gives no rule for them; README.md, "Choices".
 */
export const STYLE_NAME_RE = new RegExp(`^(?:--|[.#])?[\\p{L}\\p{N}_$-][${NAME_CHARS}]{0,197}$`, "u");

const ROUTE_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)$/;
const SIX_TOKEN_KINDS = new Set(["doctype", "event", "config", "field"]);

/**
 * May `name` be a definition of `kind`? Framework-derived definitions (flag bit 2) use FW_NAME_RE
 * with the per-kind token limits of §15.3; every other one uses CODE_NAME_RE. A name that looks
 * like a credential is never a name (§15.2).
 */
export function validDefName(name, kind, framework) {
  if (typeof name !== "string") return false;
  if (!framework) return CODE_NAME_RE.test(name) && !looksTokenShaped(name);
  if (!FW_NAME_RE.test(name) || looksTokenShaped(name)) return false;
  const t = name.split(" ");
  if (kind === "route") return t.length === 2 && ROUTE_METHOD.test(t[0]);
  if (kind === "page") return t.length === 1 || (t.length === 2 && t[0] === "layout");
  if (SIX_TOKEN_KINDS.has(kind)) return t.length <= 6;
  return t.length === 1;
}

/** A referenced name: a code name, or a framework reference such as a DocType (≤ 6 tokens). */
export function validRefName(name) {
  if (typeof name !== "string" || looksTokenShaped(name)) return false;
  return CODE_NAME_RE.test(name) || (FW_NAME_RE.test(name) && name.split(" ").length <= 6);
}

/**
 * A style name. The token check runs on the name without its `--` / `.` / `#` prefix: `-` is part
 * of the shapes' left boundary, so `--<token>` would otherwise slip past it.
 */
export const validStyleName = (name) => typeof name === "string" && STYLE_NAME_RE.test(name) && !looksTokenShaped(name.replace(/^(?:--|[.#])/, ""));

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f`\\]/;
/**
 * §1 paths: POSIX, relative to the scope root, no `.`, `..`, `.git` or empty segment, ≤ 512 chars,
 * no control character, backtick or backslash (README.md, "Choices": a backslash would be a
 * separator on Windows). Hidden characters are refused too, so a path prints as it reads.
 */
export function validPath(p) {
  if (typeof p !== "string" || !p || p.length > 512 || p.startsWith("/") || CONTROL.test(p) || HIDDEN.test(p)) return false;
  return p.split("/").every((seg) => seg && seg !== "." && seg !== ".." && seg !== ".git");
}

/** §15.3 branch names: ≤ 200 chars, no control characters, no credential shape (§15.2). */
export const validBranch = (b) => typeof b === "string" && b.length > 0 && b.length <= 200 && !CONTROL_ONLY.test(b) && !HIDDEN.test(b) && !looksTokenShaped(b);
// eslint-disable-next-line no-control-regex
const CONTROL_ONLY = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * The characters `lib/log.mjs` `printable()` strips (bidi controls, zero-width characters, tag
 * characters …). Repeated here because the engine imports nothing outside itself; a test checks
 * the two agree.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
const HIDDEN_ALL = new RegExp(HIDDEN.source, "gu");
/** Text that came from outside (a project name, a device name), safe to put in a hook or answer. */
export const printableText = (s) => String(s ?? "").replace(HIDDEN_ALL, "");

// ---- short signatures (§2.3) -----------------------------------------------------------------

const LEADING = /^(?:(?:export|default|public|private|protected|internal|static|async|pub(?:\(crate\))?|fn|def|func|function|override|open|final|abstract)\s+)+/;
const SHORT_KEEP = new RegExp(`[^${NAME_CHARS}(),… ]`, "gu");
const WORD_CHAR = /^[\p{L}\p{N}_$]$/u;
/**
 * The first index of `name` in `s` as a whole word (no letter, digit, `_` or `$` on either side),
 * or -1. >>> WHY not a RegExp built per call: compiling a `u` regex with `\p{L}` costs about 0.4 ms,
 * and `toShort` runs once per definition (400,000 at the cap): 160 s of compiling.
 */
function wordIndex(s, name) {
  const n = name.length;
  for (let i = s.indexOf(name); i >= 0; i = s.indexOf(name, i + 1)) {
    const hi = s.charCodeAt(i - 2), lo = s.charCodeAt(i - 1);
    const before = i === 0 ? "" : lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff ? s.slice(i - 2, i) : s[i - 1];
    const cp = s.codePointAt(i + n);
    const after = cp === undefined ? "" : String.fromCodePoint(cp);
    if (!(before && WORD_CHAR.test(before)) && !(after && WORD_CHAR.test(after))) return i;
  }
  return -1;
}

/**
 * `short` from `sig` (§2.3): leading modifier words dropped, kept from the name to the end of the
 * parameter list, parameter types dropped after `:` (not for Go and Rust), whitespace collapsed,
 * cut to 60 chars with `…`. Default values go too (they may hold a literal), and whatever is left
 * is limited to the name charset plus `(),… ` (§15.3), so a hook can print it as one safe line.
 * When the name is not on the signature line (a framework name such as `GET /api/x`), the name is
 * the short form.
 */
export function toShort(sig, name, lang) {
  const s = String(sig ?? "").replace(LEADING, "");
  const at = String(name).includes(" ") ? -1 : wordIndex(s, String(name));
  let out;
  if (at < 0) out = String(name);
  else {
    let rest = s.slice(at + String(name).length);
    rest = rest.replace(/^\s*<[^()]*?>/, ""); // generics between the name and the parameters
    const open = rest.match(/^\s*\(/);
    if (!open) out = String(name);
    else {
      const body = paramList(rest.slice(open[0].length));
      const typed = lang === "go" || lang === "rust";
      const params = splitTop(body).map((p) => {
        let q = p.trim();
        if (!typed) q = cutTop(q, ":");
        q = cutTop(q, "=");
        return q.trim();
      }).filter(Boolean);
      out = `${name}(${params.join(", ")})`;
    }
  }
  out = out.replace(SHORT_KEEP, " ").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s+,/g, ",").trim();
  return out.length > 60 ? out.slice(0, 59) + "…" : out;
}

/** The text inside the parentheses that open at the start of `s` (already past the `(`). */
function paramList(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c)) {
      if (depth === 0 && c === ")") return s.slice(0, i);
      if (c !== ">" || depth > 0) depth = Math.max(0, depth - 1);
    }
  }
  return s;
}
function splitTop(s) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c)) depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
/** `s` up to the first `ch` at bracket depth 0 (`=>` and `==` are not an `=`). */
function cutTop(s, ch) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c) && !(c === ">" && s[i - 1] === "=")) depth = Math.max(0, depth - 1);
    else if (c === ch && depth === 0 && s[i + 1] !== ">" && s[i + 1] !== "=" && s[i - 1] !== "=") return s.slice(0, i);
  }
  return s;
}

// ---- name paths (§11.1) ----------------------------------------------------------------------

/**
 * Parse a symbol argument: `a`, `P/a` (P may itself be `Q/P`), `/a` (top level only), or
 * `src/x.ts:42` (the innermost definition holding line 42 of that file).
 * → `{ type: "name", name, parents: string[], topLevel }` or `{ type: "line", path, line }`.
 */
export function parseNamePath(raw) {
  const s = String(raw ?? "").trim();
  const at = s.match(/^(.+):(\d+)$/);
  if (at && (at[1].includes("/") || /\.[A-Za-z0-9]{1,6}$/.test(at[1])) && !/\s/.test(at[1])) {
    return { type: "line", path: at[1].replace(/^\.\//, ""), line: Number(at[2]) };
  }
  if (s.startsWith("/") && !s.slice(1).includes("/")) return { type: "name", name: s.slice(1), parents: [], topLevel: true };
  // a framework name holds spaces and slashes (`GET /api/x`): only a space-free text is a name path
  if (!s.includes(" ") && s.includes("/") && !s.startsWith("/")) {
    const parts = s.split("/").filter(Boolean);
    return { type: "name", name: parts.pop() || "", parents: parts, topLevel: false };
  }
  return { type: "name", name: s, parents: [], topLevel: false };
}

/** Split a name into lowercase segments: camelCase, PascalCase, snake_case, kebab-case, dots (§6.4). */
export function nameSegments(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}
