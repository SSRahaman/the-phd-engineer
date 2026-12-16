import { isSearchKind, rank, type Prepared, type SearchKind } from "./rank";
import { highlight, snippet, type Excerpt } from "./snippet";
import { parseQuery } from "./text";

/**
 * A search request → the answer the route, the palette and `phd_search` all share.
 * Pure: the held text comes in as an argument (`corpus.ts` reads it), so every rule here is tested
 * without a store.
 *
 * >>> RULE: a bad parameter is refused BY NAME and never quoted back. The message says which
 * parameter and what it must be; what the caller sent is not in it. (A value echoed into an error
 * is how a crafted link gets its text onto a trusted page, or into a log.)
 * >>> RULE: an empty or wordless query is an answer, not an error: 200 with no hits. A person
 * mid-word in the palette must not see a failure.
 */

export const LIMIT_DEFAULT = 20;
export const LIMIT_MAX = 50;
/** The most hits one query can reach, over all its pages. */
export const REACH_MAX = 200;

export interface SearchParams {
  q: string;
  kinds: ReadonlySet<SearchKind>;
  projectId: string | null;
  limit: number;
  offset: number;
}
export type ParamsResult = { ok: true; params: SearchParams } | { ok: false; message: string };

const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `get`: how to read one parameter (a URL's `searchParams.get`, or a tool's argument). */
export function readParams(get: (name: string) => string | null | undefined): ParamsResult {
  const bad = (message: string): ParamsResult => ({ ok: false, message });
  const q = get("q") ?? "";
  if (q.length > 2000) return bad("q: at most 2,000 characters.");

  const kinds = new Set<SearchKind>();
  const rawKinds = get("kinds");
  if (rawKinds != null && rawKinds !== "") {
    if (rawKinds.length > 400) return bad("kinds: too long.");
    for (const part of rawKinds.split(",")) {
      const k = part.trim();
      if (!k) continue;
      if (!isSearchKind(k)) return bad("kinds: a comma-separated list of kinds (project, board, card, note, doc, memory, roadmap, sop, cheatsheet, abbreviation, file, session, device, skill).");
      kinds.add(k);
    }
  }

  const rawProject = get("project");
  let projectId: string | null = null;
  if (rawProject != null && rawProject !== "") {
    if (!PROJECT_ID.test(rawProject)) return bad("project: a project id.");
    projectId = rawProject;
  }

  let limit = LIMIT_DEFAULT;
  const rawLimit = get("limit");
  if (rawLimit != null && rawLimit !== "") {
    if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > LIMIT_MAX) return bad(`limit: a whole number from 1 to ${LIMIT_MAX}.`);
    limit = Number(rawLimit);
  }

  let offset = 0;
  const rawCursor = get("cursor");
  if (rawCursor != null && rawCursor !== "") {
    // The cursor is what `nextCursor` handed out: a position in the ranked list, under REACH_MAX.
    if (!/^\d{1,3}$/.test(rawCursor) || Number(rawCursor) >= REACH_MAX) return bad("cursor: the nextCursor of an earlier answer.");
    offset = Number(rawCursor);
  }
  return { ok: true, params: { q, kinds, projectId, limit, offset } };
}

export interface SearchHit {
  kind: SearchKind;
  id: string;
  ref: string | null;
  title: Excerpt;
  snippet: Excerpt | null;
  projectId: string | null;
  projectName: string | null;
  url: string;
  updatedAt: string | null;
}
export interface SearchAnswer {
  /** The words that were searched for, as understood (lower case, without accents or punctuation). */
  query: string;
  hits: SearchHit[];
  /** Matches per kind, over the whole ranked list (not just this page). */
  counts: Partial<Record<SearchKind, number>>;
  total: number;
  nextCursor: string | null;
  /** True when the answer may be missing something: see `missing` and `capped`. */
  partial: boolean;
  /** Kinds that could not be read for this answer. */
  missing: SearchKind[];
  /** Kinds that were searched, but not whole (more rows than are read, or long texts cut short). */
  capped: SearchKind[];
}

export interface AnswerInput {
  items: readonly Prepared[];
  missing: readonly SearchKind[];
  capped: readonly SearchKind[];
  projectNames: ReadonlyMap<string, string>;
}

export function answer(input: AnswerInput, p: SearchParams): SearchAnswer {
  const wanted = (k: SearchKind) => !p.kinds.size || p.kinds.has(k);
  const missing = input.missing.filter(wanted);
  const capped = input.capped.filter(wanted);
  const base = { missing, capped, partial: missing.length > 0 || capped.length > 0 };
  const q = parseQuery(p.q);
  if (!q) return { query: "", hits: [], counts: {}, total: 0, nextCursor: null, ...base };

  const ranked = rank(input.items, q, { kinds: p.kinds, projectId: p.projectId });
  const counts: Partial<Record<SearchKind, number>> = {};
  for (const r of ranked) counts[r.item.kind] = (counts[r.item.kind] ?? 0) + 1;

  const reach = Math.min(ranked.length, REACH_MAX);
  const end = Math.min(p.offset + p.limit, reach);
  const hits: SearchHit[] = [];
  for (let i = p.offset; i < end; i++) {
    const it = ranked[i].item;
    hits.push({
      kind: it.kind, id: it.id, ref: it.ref,
      title: highlight(it.title, q.tokens),
      snippet: snippet(it.body, q.tokens),
      projectId: it.projectId,
      projectName: it.projectId ? input.projectNames.get(it.projectId) ?? null : null,
      url: it.url, updatedAt: it.updatedAt,
    });
  }
  return { query: q.phrase, hits, counts, total: ranked.length, nextCursor: end < reach ? String(end) : null, ...base };
}
