/**
 * Text for the workspace search: one way to fold a string for matching, one way to turn stored
 * content into plain text, one way to read a query. Pure — no store, no network, no clock.
 *
 * Design: docs/designs/search.md. Used by `rank.ts` (matching) and `snippet.ts` (excerpts).
 */

/*
  ── folding ────────────────────────────────────────────────────────────────────────────────────
  >>> WHY fold at all: a person types `cafe` and means the note called "Café"; types `istanbul`
  and means "İstanbul". Matching is done on a FOLDED copy: compatibility-decomposed, lower-cased,
  accents removed.

  >>> RULE: folding is defined per code point, and a whole string folds to the concatenation of
  its code points' folds. That is what lets `foldWithMap` say which original characters a match
  in the folded text came from (the highlight). JavaScript's own whole-string `toLowerCase()` is
  NOT such a function: it lower-cases a final capital sigma differently from one inside a word,
  so the fold of a string and the folds of its pieces would disagree and a highlight would land
  one character off. Both sigmas fold to the same letter here.
*/

const ASCII = /^[\x00-\x7f]*$/;
const MARKS = /\p{M}+/gu;

function foldPoint(ch: string): string {
  const code = ch.charCodeAt(0);
  if (ch.length === 1 && code < 0x80) return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : ch;
  // NFKD splits a letter from its accents and a ligature into its letters; the accents (marks)
  // are then dropped. A capital dotted I becomes "i" either way round.
  return ch.normalize("NFKD").toLowerCase().replace(MARKS, "").replace(/ς/g, "σ");
}

/** The folded form of `text` — what tokens are matched against. */
export function fold(text: string): string {
  if (ASCII.test(text)) return text.toLowerCase();
  let out = "";
  for (const ch of text) out += foldPoint(ch);
  return out;
}

export interface FoldMap {
  folded: string;
  /** For folded unit k: where the original character that produced it starts in the original text. */
  start: number[];
  /** For folded unit k: where that original character ends (exclusive). */
  end: number[];
}

/**
 * `fold(text)` together with the way back: a match `[a, b)` in `folded` covers the original
 * characters `[start[a], end[b - 1])`.
 *
 * >>> WHY two arrays and not one: one original character can fold to several units (a ligature
 * "fi" is ONE character and folds to "f" + "i") and to none (a combining accent). A match that
 * ends in the middle of such a character must cover the whole character, never half of it, and
 * a letter is covered together with the accents that follow it.
 */
export function foldWithMap(text: string): FoldMap {
  let folded = "";
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const ch of text) {
    const f = foldPoint(ch);
    for (let i = 0; i < f.length; i++) { start.push(at); end.push(at + ch.length); }
    // A character that folds to nothing (an accent typed after its letter) belongs to the
    // character before it: marking "cafe" in "cafe" + accent must not leave the accent outside.
    if (!f.length) for (let k = end.length - 1, of = start[k]; k >= 0 && start[k] === of; k--) end[k] = at + ch.length;
    folded += f;
    at += ch.length;
  }
  return { folded, start, end };
}

const WORD = /[\p{L}\p{N}]/u;

/** True when the unit at `i` of a folded string is a letter or a digit (false past either end). */
export function isWordUnit(s: string, i: number): boolean {
  if (i < 0 || i >= s.length) return false;
  const c = s.charCodeAt(i);
  if (c < 0x80) return (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
  // Half of a surrogate pair: letters outside the basic plane count as word characters.
  if (c >= 0xd800 && c <= 0xdfff) return true;
  return WORD.test(s[i]);
}

/*
  ── plain text ─────────────────────────────────────────────────────────────────────────────────
  Cards and doc-format notes store rich HTML; SOP steps, memory and Markdown notes store text.
  Search reads all of them as plain text.

  >>> RULE: what `plain()` returns is TEXT, never markup, and it is the only form a search answer
  carries. Whoever shows it renders it as text (React does by default; the MCP tool sends it as
  a line of Markdown). So `&lt;script&gt;` in a note comes out as the eleven visible characters
  it stands for and can do nothing.

  >>> RULE: no control characters and no direction overrides leave here. A direction override
  (U+202A..202E, U+2066..2069) inside a title would let one row's text reorder the row it is shown
  in — a result that reads as a different file name than the one it opens.
*/

/** A tag must open with a letter, so `a < b and c > d` in Markdown keeps its words. */
const TAG = /<\/?[A-Za-z][^<>]*>/g;
const TAG_OR_COMMENT = /<!--[\s\S]*?-->|<\/?[A-Za-z][^<>]*>/g;
/** Block ends become a space, so "…end</p><p>Start…" does not join two words. */
const BREAKS = /<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th|\/blockquote|\/pre)\b[^<>]*>/gi;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]+/g;
const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/g;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/**
 * Stored content as one line of plain text, at most `max` characters.
 *
 * Entities are decoded ONCE, after the tags are gone: `&amp;lt;` is the text `&lt;`, not `<`.
 */
export function plain(raw: unknown, max = 4000): string {
  if (typeof raw !== "string" || !raw) return "";
  // Bound the work as well as the result: nothing past a generous multiple of `max` is read.
  let s = raw;
  if (raw.length > max * 6) {
    s = raw.slice(0, max * 6);
    // The slice may end inside a tag; half a tag is not text.
    const open = s.lastIndexOf("<");
    if (open > s.lastIndexOf(">")) s = s.slice(0, open);
  }
  if (s.includes("<")) {
    s = s.replace(BREAKS, " ");
    // Behind the last "-->" no comment ends. Looked for there, its end costs a whole reading for every "<!--" (#card1565).
    const end = s.lastIndexOf("-->") + 3;
    s = end < 3 ? s.replace(TAG, "") : s.slice(0, end).replace(TAG_OR_COMMENT, "") + s.slice(end).replace(TAG, "");
  }
  if (s.includes("&")) {
    s = s.replace(ENTITY, (_m, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name) return NAMED[name];
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : " ";
    });
  }
  return oneLine(s, max);
}

/** Text that never was markup (a name in a program, a line of its description) as one line, at most `max` units: what `plain` does last. */
export const oneLine = (s: string, max: number): string => cut(s.replace(UNSAFE, " ").replace(/\s+/g, " ").trim(), max);

/** The first `max` units of `s`, never ending on half of a surrogate pair. */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}

/**
 * What a computer sent, at most `max` units of it, as every database can keep it.
 * >>> WHY: PostgreSQL holds neither a zero byte nor half an emoji. A cut of ours went through an emoji, and the whole
 * conversation was refused, again at each try (#card1797).
 */
export const storable = (s: string, max = Infinity): string => cut(s.replace(/\u0000/g, " ").toWellFormed(), max);

/**
 * What in a JSON text the database in use cannot hold, or null. There each of the two stands as an escape, and a whole emoji as itself or as two.
 * >>> WHY not for every database: SQLite holds both. Whoever has one in a text there sends it along as what they read before, and could not
 * change that text any more.
 */
export function unstorable(json: string, backend: string): "half an emoji" | "a zero byte" | null {
  if ((backend !== "firestore" && backend !== "postgres") || !/\\u(?:0000|d[89a-f])/i.test(json)) return null;
  const alone = json.replace(/\\\\/g, ".").replace(/\\ud[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}/gi, ".");
  return /\\ud[89a-f]/i.test(alone) ? "half an emoji" : backend === "postgres" && alone.includes("\\u0000") ? "a zero byte" : null;
}

/*
  ── the query ──────────────────────────────────────────────────────────────────────────────────
*/

export const QUERY_MAX = 200;
export const TOKENS_MAX = 8;
export const TOKEN_MAX = 64;

export interface Query {
  /** The kept words joined by single spaces — the query as one phrase, folded. */
  phrase: string;
  /** The words to find. Every one of them must be found (see rank.ts). At most TOKENS_MAX. */
  tokens: string[];
  /** Set when the whole query is one ref such as `#task34` or `proj7` (folded, without the `#`). */
  ref: string | null;
}

const SPLIT = /[^\p{L}\p{N}]+/u;
const REF = /^#?([a-z]{2,12}\d{1,9})$/;

/**
 * Read what a person typed. Null when there is nothing to look for (empty, or punctuation only).
 *
 * >>> RULE: the query is bounded here, once: QUERY_MAX characters are read, TOKENS_MAX words are
 * kept, a word is cut at TOKEN_MAX. The cost of one search is then (items) x (words), both capped,
 * whatever is typed or pasted.
 */
export function parseQuery(input: unknown): Query | null {
  if (typeof input !== "string") return null;
  const folded = fold(cut(input.trim(), QUERY_MAX));
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of folded.split(SPLIT)) {
    const t = cut(part, TOKEN_MAX);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    tokens.push(t);
    if (tokens.length === TOKENS_MAX) break;
  }
  if (!tokens.length) return null;
  const ref = REF.exec(folded.trim());
  return { phrase: tokens.join(" "), tokens, ref: ref ? ref[1] : null };
}
