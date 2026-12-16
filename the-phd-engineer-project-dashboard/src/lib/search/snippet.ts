/**
 * Excerpts for the workspace search: the part of a text that shows why it matched, and which
 * characters of it to mark. Pure.
 *
 * Design: docs/designs/search.md §4.
 *
 * >>> RULE: an excerpt is `{ text, ranges }` — plain text plus offsets into THAT text. It is never
 * markup. The screen wraps each range in <mark> itself; nothing a note contains can become a tag.
 * (`plain()` in text.ts is what makes stored content plain; excerpts are cut from its result.)
 */
import { cut, foldWithMap, isWordUnit, type FoldMap } from "./text";

export type Range = [start: number, end: number];
export interface Excerpt { text: string; ranges: Range[] }

export const SNIPPET_MAX = 160;
export const TITLE_MAX = 140;
/** How much text is kept before the first match, so the match is read in its sentence. */
const LEAD = 48;
/** How far a cut may move to land on a space instead of the middle of a word. */
const SNAP = 16;
const RANGES_MAX = 16;
const ELLIPSIS = "…";

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Every place a word occurs in the folded text, as ranges of the ORIGINAL text. */
function occurrences(map: FoldMap, words: readonly string[], from: number, to: number): Range[] {
  const out: Range[] = [];
  for (const word of words) {
    if (!word) continue;
    let at = map.folded.indexOf(word);
    while (at !== -1 && out.length < RANGES_MAX * 4) {
      const a = map.start[at], b = map.end[at + word.length - 1];
      if (a >= from && b <= to) out.push([a, b]);
      at = map.folded.indexOf(word, at + word.length);
    }
  }
  return out;
}

/** Sorted, with overlapping and touching ranges joined, at most RANGES_MAX of them. */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Range[] = [];
  for (const [a, b] of sorted) {
    if (b <= a) continue;
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out.slice(0, RANGES_MAX);
}

/**
 * The match the excerpt is built around, as `[start, end)` of the original text: the first match
 * that opens a word, or failing that the first match of any kind. Null when no word is there.
 */
function anchor(map: FoldMap, words: readonly string[]): Range | null {
  let first = -1, firstLen = 0, opening = -1, openingLen = 0;
  for (const word of words) {
    if (!word) continue;
    let at = map.folded.indexOf(word);
    if (at !== -1 && (first === -1 || at < first)) { first = at; firstLen = word.length; }
    for (let n = 0; at !== -1 && n < 8; n++) {
      if (!isWordUnit(map.folded, at - 1)) { if (opening === -1 || at < opening) { opening = at; openingLen = word.length; } break; }
      at = map.folded.indexOf(word, at + 1);
    }
  }
  const at = opening !== -1 ? opening : first, len = opening !== -1 ? openingLen : firstLen;
  return at === -1 ? null : [map.start[at], map.end[at + len - 1]];
}

/**
 * A title with its matches marked. The title is shown whole unless it is longer than `max`.
 */
export function highlight(title: string, words: readonly string[], max = TITLE_MAX): Excerpt {
  const text = title.length > max ? cut(title, max - 1) + ELLIPSIS : title;
  const shown = title.length > max ? text.length - 1 : text.length;
  return { text, ranges: mergeRanges(occurrences(foldWithMap(text.slice(0, shown)), words, 0, shown)) };
}

/**
 * The part of `body` around the first match, at most `max` characters plus an ellipsis at each
 * cut end. When no word is in the body (the title matched), the start of the body, unmarked.
 * Null when there is no body to show.
 */
export function snippet(body: string, words: readonly string[], max = SNIPPET_MAX): Excerpt | null {
  if (!body) return null;
  const map = foldWithMap(body);
  const hit = anchor(map, words);
  /*
    >>> RULE: the match the excerpt is built around is always inside it. Each step that moves a
    cut (to a space, off half a character) is checked against the match, and the text kept before
    the match shrinks with `max`, so a short excerpt still reaches the match.
  */
  const lead = Math.min(LEAD, Math.floor(max / 3));

  let from = 0;
  if (hit && hit[0] > lead) {
    from = hit[0] - lead;
    // Start on a word, not inside one — but never move past the match itself.
    const space = body.indexOf(" ", from);
    if (space !== -1 && space - from <= SNAP && space < hit[0]) from = space + 1;
    if (isLow(body.charCodeAt(from))) from++;
  }
  let to = Math.min(body.length, from + max);
  if (to < body.length) {
    const space = body.lastIndexOf(" ", to);
    if (space > from && to - space <= SNAP && space >= (hit ? hit[1] : from)) to = space;
    if (isHigh(body.charCodeAt(to - 1))) to--;
  }

  const open = from > 0 ? ELLIPSIS : "";
  const text = open + body.slice(from, to) + (to < body.length ? ELLIPSIS : "");
  const shift = open.length - from;
  return { text, ranges: mergeRanges(occurrences(map, words, from, to)).map(([a, b]): Range => [a + shift, b + shift]) };
}
