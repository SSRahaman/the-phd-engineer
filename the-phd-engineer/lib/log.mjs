/**
 * Terminal output — and the one place that makes sure a token can never reach it.
 *
 * >>> RESTRICTION: NEVER print or log a token. `redact()` is the last line of defence: every
 * debug line, every error the CLI prints and every line the detached worker writes to its log goes
 * through it, so a token that somehow ended up inside an error message or a URL still comes out
 * as `phd_***`. It is a net, not a licence — no caller may pass a token to these functions.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const colour = () => process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code) => (s) => (colour() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const b = wrap(1);
export const dim = wrap(2);
export const ok = wrap(32);
export const warn = wrap(33);
export const bad = wrap(31);

const TOKEN_RES = [
  // every token this product mints (`phd_…`, `phd_dev_…`, `phd_at_…`, `phd_rt_…`). The lookahead
  // (a digit or capital somewhere) is what keeps a TOOL name like `phd_index_project` readable.
  /phd_(?:dev_|at_|rt_)?(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{12,}/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,       // an Authorization header value, whatever it holds
  /(\/\/)[^/@\s:]+:[^/@\s]+@/g,                // user:password@ inside a URL
];
export function redact(value) {
  let s = typeof value === "string" ? value : value instanceof Error ? value.message : safeJson(value);
  s = s.replace(TOKEN_RES[0], "phd_***").replace(TOKEN_RES[1], "$1***").replace(TOKEN_RES[2], "$1***@");
  return s;
}
function safeJson(v) { try { return JSON.stringify(v); } catch { return String(v); } }

/**
 * Text that came from somewhere else (a dashboard's answer, a file in a repository), safe to print.
 * >>> RESTRICTION: C0 controls and DEL (ESC starts a sequence that can restyle, retitle or relink
 * the terminal), the C1 controls U+0080–U+009F (a terminal that reads UTF-8 C1 treats U+009B as
 * ESC [), the bidirectional overrides and isolates (they make printed text read differently
 * from what it is — "Trojan Source"), U+2028 / U+2029 (line and paragraph separators, which some
 * terminals and viewers break the line on), and the characters that draw nothing: U+00AD (soft
 * hyphen), U+034F, U+180E, U+200B / U+200C (zero width space and non-joiner), U+2060–U+2064 and
 * U+206A–U+206F, U+FEFF, U+FFF9–U+FFFB (interlinear annotation) and the tag characters
 * U+E0000–U+E007F (they can carry hidden ASCII: "ASCII smuggling") — all removed. U+200D (zero
 * width joiner) and the variation selectors are kept: emoji are built from them.
 * Use it on every string the person did not type and the agent did not write.
 */
export const printable = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu, "");

/**
 * A name, a folder or an address in a command that a person or Claude may copy: in quotes when it has to be.
 * >>> RESTRICTION: it can come from a repository that somebody else wrote. In single quotes a shell starts nothing.
 */
export const spoken = (s) => (/^[\p{L}\p{N}\p{M}._/:@+-][\p{L}\p{N}\p{M}._/~:@+-]*$/u.test(s) ? s : /["$`\\!]/.test(s) ? `'${s.replaceAll("'", "'\\''")}'` : `"${s}"`);

/**
 * JSON for a terminal or a pipe: the same value as `JSON.stringify(value, null, 2)`, with every
 * character `printable()` would strip written as a JSON escape instead.
 *
 * >>> WHY: `JSON.stringify` escapes the ASCII control characters and nothing else. A dependency
 * name from a cloned repository can hold a bidi override or a zero-width character, and `--json`
 * output is read in a terminal as often as it is piped. Escaped, the text shows what is really
 * there, and a program that parses it gets exactly the same string back.
 */
export function terminalJson(value) {
  let out = "";
  for (const ch of JSON.stringify(value, null, 2)) {
    if (ch === "\n" || printable(ch) === ch) { out += ch; continue; }
    for (let i = 0; i < ch.length; i++) out += String.fromCharCode(92) + "u" + ch.charCodeAt(i).toString(16).padStart(4, "0");
  }
  return out;
}

/** How many columns of a terminal a text takes: a sign that sits on the one before it takes none, Chinese and emoji take two. */
export const shownWidth = (s) => [...String(s)].reduce((n, ch) => n + (/[\p{Mn}\p{Me}\p{Cf}]/u.test(ch) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(ch) ? 2 : 1), 0);

/**
 * The first `most` characters of a text, without half a letter at the end: an emoji and a letter with its accent are several characters.
 * >>> WHY only the end is looked at: the text can be a file of any size.
 */
export function wholeLetters(text, most) {
  if (text.length <= most) return text;
  const from = Math.max(0, most - 60);
  let end = from;
  for (const { index, segment } of new Intl.Segmenter().segment(text.slice(from, most + 60))) {
    if (from + index + segment.length > most) break;
    end = from + index + segment.length;
  }
  return text.slice(0, end);
}

export const say = (...a) => { process.stdout.write(a.join(" ") + "\n"); };
export const err = (...a) => { process.stderr.write(a.map(redact).join(" ") + "\n"); };

export const debugOn = (env = process.env) => env.PHD_DEBUG === "1";
/** stderr, only with PHD_DEBUG=1 — a hook must otherwise be silent (see lib/hooks.mjs). */
export function debug(...a) {
  if (debugOn()) process.stderr.write("[phd] " + a.map(redact).join(" ") + "\n");
}
/** Append to a log file (the detached worker's only voice). Best-effort; never throws. */
export function logTo(file, ...a) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${a.map(redact).join(" ")}\n`);
  } catch { /* a log that cannot be written must not break the work */ }
}

/**
 * An error the user can act on: `message` says what is wrong, `fix` says exactly what to run.
 * The CLI prints both and exits with `code`; anything else that reaches the top is a bug.
 */
export class Fail extends Error {
  constructor(message, { fix = null, code = 1 } = {}) {
    super(message);
    this.name = "Fail";
    this.fix = fix;
    this.exitCode = code;
  }
}

export const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export function ago(iso) {
  const t = Date.parse(iso || "");
  if (Number.isNaN(t)) return "never";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
