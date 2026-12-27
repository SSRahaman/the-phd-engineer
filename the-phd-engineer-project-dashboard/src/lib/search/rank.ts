/**
 * Ranking for the workspace search. Pure: given prepared items and a parsed query, it says which
 * items match and in which order. No store, no network, no clock.
 *
 * Design: docs/designs/search.md §3. The numbers below are that section's table.
 */
import { fold, isWordUnit, type Query } from "./text";

/** Every kind of thing a search can answer with. The order is the order groups are shown in. */
export const SEARCH_KINDS = [
  "project", "board", "card", "note", "doc", "memory", "roadmap", "sop", "cheatsheet",
  "abbreviation", "file", "session", "device", "skill",
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export function isSearchKind(v: unknown): v is SearchKind {
  return typeof v === "string" && (SEARCH_KINDS as readonly string[]).includes(v);
}

/** The kinds, with the words a person reads for each (one and many). The palette and `phd_search` share them. */
export const KIND_LABEL: Record<SearchKind, [one: string, many: string]> = {
  project: ["Project", "Projects"], board: ["Board", "Boards"], card: ["Card", "Cards"], note: ["Note", "Notes"],
  doc: ["Doc", "Docs"], memory: ["Memory", "Memory"], roadmap: ["Roadmap item", "Roadmap"], sop: ["SOP step", "SOP"],
  cheatsheet: ["Cheat sheet", "Cheat sheets"], abbreviation: ["Abbreviation", "Abbreviations"], file: ["File", "Files"],
  session: ["Session", "Sessions"], device: ["Device", "Devices"], skill: ["Skill", "Skills"],
};

/** One searchable thing, as a source hands it over (sources.ts). All text is plain text. */
export interface SearchItem {
  kind: SearchKind;
  id: string;
  /** `task34`, `proj7` — without the `#`. Only projects and cards have one. */
  ref: string | null;
  title: string;
  /** Plain text, already bounded by the source. May be empty. */
  body: string;
  projectId: string | null;
  /** Where the thing opens in the app. A path, never an absolute address. */
  url: string;
  /** ISO time of the last change, when the kind records one. */
  updatedAt: string | null;
}

/** An item with its folded text, computed once when the corpus is read — never per keystroke. */
export interface Prepared extends SearchItem {
  titleF: string;
  bodyF: string;
  refF: string | null;
}

export function prepare(item: SearchItem): Prepared {
  return { ...item, titleF: fold(item.title), bodyF: fold(item.body), refF: item.ref ? fold(item.ref.replace(/^#/, "")) : null };
}

/*
  ── the score ──────────────────────────────────────────────────────────────────────────────────
  >>> RULE 1 — every word must be found (in the title, the ref or the body). A search for
  `deploy checklist` never answers with something that only says "deploy". More words narrow.

  >>> RULE 2 — a title always outranks a body. The weakest title match (4) is worth more than
  the strongest body match (3 x 0.25): what a thing is CALLED is what people remember of it.

  >>> RULE 3 — whole word > start of a word > inside a word. `card` finds "Card", then
  "Cardboard", then "Discard".

  >>> RULE 4 — the exact ref wins outright. `#task34` is a name; whatever else mentions it comes
  after the card itself.

  >>> RULE 5 — ties go to the most recently changed, then to the title, kind and id, so the order
  is total: the same corpus and query always give the same list, and a page of results does not
  reshuffle between two requests.
*/
export const WEIGHT = {
  titleWord: 12, titleStart: 8, titleInside: 4,
  refExact: 20, refStart: 6,
  bodyWord: 3, bodyStart: 2, bodyInside: 1, bodyShare: 0.25,
  titleIsPhrase: 40, titleStartsWithPhrase: 20, titleHasPhrase: 10, bodyHasPhrase: 2,
  exactRef: 1000,
} as const;

/** How many occurrences of one word are looked at in one field before settling for the best seen. */
const LOOK = 12;

/** 3 = a whole word, 2 = the start of a word, 1 = inside a word, 0 = not there. */
export function matchClass(hay: string, word: string): 0 | 1 | 2 | 3 {
  let best: 0 | 1 | 2 | 3 = 0;
  let at = hay.indexOf(word);
  for (let n = 0; at !== -1 && n < LOOK; n++) {
    const opens = !isWordUnit(hay, at - 1);
    if (opens && !isWordUnit(hay, at + word.length)) return 3;
    if (opens) best = 2; else if (best < 1) best = 1;
    at = hay.indexOf(word, at + 1);
  }
  return best;
}

const TITLE = [0, WEIGHT.titleInside, WEIGHT.titleStart, WEIGHT.titleWord] as const;
const BODY = [0, WEIGHT.bodyInside, WEIGHT.bodyStart, WEIGHT.bodyWord] as const;

/** 0 when the item does not match the query; otherwise the higher, the better. */
export function score(item: Prepared, q: Query): number {
  let total = 0;
  for (const word of q.tokens) {
    const inTitle = TITLE[matchClass(item.titleF, word)];
    const inRef = item.refF ? (item.refF === word ? WEIGHT.refExact : item.refF.startsWith(word) ? WEIGHT.refStart : 0) : 0;
    const inBody = BODY[matchClass(item.bodyF, word)];
    const got = Math.max(inTitle, inRef) + inBody * WEIGHT.bodyShare;
    if (got === 0) return 0; // RULE 1
    total += got;
  }
  if (item.titleF === q.phrase) total += WEIGHT.titleIsPhrase;
  else if (item.titleF.startsWith(q.phrase)) total += WEIGHT.titleStartsWithPhrase;
  else if (q.tokens.length > 1 && item.titleF.includes(q.phrase)) total += WEIGHT.titleHasPhrase;
  if (q.tokens.length > 1 && item.bodyF.includes(q.phrase)) total += WEIGHT.bodyHasPhrase;
  if (q.ref && item.refF === q.ref) total += WEIGHT.exactRef; // RULE 4
  return total;
}

export interface Ranked { item: Prepared; score: number }

export interface RankFilter {
  /** Only these kinds. Absent or empty = every kind. */
  kinds?: ReadonlySet<SearchKind>;
  /** Only things that belong to this project (the project itself included). */
  projectId?: string | null;
}

function byRank(a: Ranked, b: Ranked): number {
  if (a.score !== b.score) return b.score - a.score;
  const at = a.item.updatedAt ?? "", bt = b.item.updatedAt ?? "";
  if (at !== bt) return at < bt ? 1 : -1; // newest first; no time sorts last
  if (a.item.titleF !== b.item.titleF) return a.item.titleF < b.item.titleF ? -1 : 1;
  if (a.item.kind !== b.item.kind) return SEARCH_KINDS.indexOf(a.item.kind) - SEARCH_KINDS.indexOf(b.item.kind);
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}

/** Every matching item, best first. */
export function rank(items: readonly Prepared[], q: Query, filter: RankFilter = {}): Ranked[] {
  const kinds = filter.kinds && filter.kinds.size ? filter.kinds : null;
  const out: Ranked[] = [];
  for (const item of items) {
    if (kinds && !kinds.has(item.kind)) continue;
    if (filter.projectId && item.projectId !== filter.projectId && !(item.kind === "project" && item.id === filter.projectId)) continue;
    const s = score(item, q);
    if (s > 0) out.push({ item, score: s });
  }
  return out.sort(byRank);
}
