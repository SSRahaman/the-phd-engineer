import "server-only";
import { getStore } from "@/lib/store";
import type { DataStore, SearchRows } from "@/lib/store/types";
import { subscribe, type LiveEvent } from "@/lib/live";
import { listSessions } from "@/lib/claude/sessions";
import { listDevices } from "@/lib/devices";
import { publishedSkillsForSearch } from "@/lib/skills/service";
import { prepare, SEARCH_KINDS, type Prepared, type SearchItem, type SearchKind } from "./rank";
import { plain } from "./text";
import {
  abbreviationItems, boardItems, cardItems, cheatsheetItems, deviceItems, docItems, fileItems, fitBodies, memoryItems,
  noteItems, projectItems, roadmapItems, sessionItems, skillItems, sopItems, TITLE_READ,
  type DeviceRow, type SessionRow, type SkillRow,
} from "./sources";

/**
 * The workspace's searchable text, held in this instance's memory for a short time.
 *
 * >>> WHY held at all: a search is typed a letter at a time. Reading every table for each letter
 * would cost thousands of billed reads per word; reading once and holding the text for two
 * minutes costs the same as opening a few screens (docs/designs/search.md, section 5).
 *
 * >>> RULE (what makes holding text safe to live with):
 * 1. Every source is BOUNDED (`SEARCH_CAPS`), and each kind's bodies fit a budget of characters
 *    (`BODY_BUDGET`). When either bound bites, the answer says so (`capped`) — never silently.
 * 2. A change drops what it touched AT ONCE (the live feed, `AREA_DROPS`), so a deleted card is not
 *    found a moment later. The two-minute age limit is only the backstop for a change this
 *    instance never heard of.
 * 3. A search never waits long: past `DEADLINE_MS` it answers with what it has and names the
 *    kinds it could not read (`missing`). The slow read carries on and serves the next search.
 * 4. The held text is the WORKSPACE's, not a caller's. Who may search is decided by the route
 *    before this is called; any narrower rule (a per-project token) must filter per caller,
 *    after this, and never be baked into what is held.
 */

/** The most rows read per source. Newest first, so what is left out is the oldest. */
export const SEARCH_CAPS = {
  projects: 500, boards: 500, columns: 5000, cards: 2000, notes: 1000, docs: 500, memory: 2000, roadmap: 1000,
  sop: 1000, cheatsheets: 300, abbreviations: 500, drive: 2000, sessions: 300, marks: 5000, devices: 100, skills: 200,
} as const;
export type SourceName = keyof typeof SEARCH_CAPS;
/** How long read text is trusted when nothing said it changed. */
export const HOLD_MS = 120_000;
/** The longest one search waits for a source that is not held yet. */
export const DEADLINE_MS = 2500;
/** Characters of body text held per kind (titles are on top of this and always whole). */
export const BODY_BUDGET = 1_000_000;

const ROW_SOURCES: readonly (keyof SearchRows)[] = [
  "projects", "boards", "columns", "cards", "notes", "docs", "memory", "roadmap", "sop", "cheatsheets", "abbreviations", "drive",
];

/** Which sources a kind is built from. The FIRST is the kind's own; the rest only help (a card's board, a session's name). */
const KIND_SOURCES: Record<SearchKind, readonly SourceName[]> = {
  project: ["projects"], board: ["boards"], card: ["cards", "columns", "boards"], note: ["notes"], doc: ["docs"],
  memory: ["memory"], roadmap: ["roadmap"], sop: ["sop"], cheatsheet: ["cheatsheets"], abbreviation: ["abbreviations"],
  file: ["drive"], session: ["sessions", "marks"], device: ["devices"], skill: ["skills"],
};
/** Sources a kind can do without (it is built with what there is). */
const OPTIONAL: ReadonlySet<SourceName> = new Set<SourceName>(["marks"]);

/**
 * A change on the live feed → the sources to drop.
 * >>> WHY some events drop nothing: a Claude session syncs every few seconds while it runs, and a
 * device reports in on every session start. Dropping 300 sessions for each of those would make
 * every search during a working session a full re-read. Their names do not change on a sync, so
 * those events wait for the age limit; a rename or a delete drops at once.
 * >>> WHY deleting a project (or restoring from the bin) drops every table: the store deletes a
 * project's boards, cards, notes and the rest with it, and a restore brings them back.
 */
export function sourcesDroppedBy(ev: Pick<LiveEvent, "area" | "action">): readonly SourceName[] {
  switch (ev.area) {
    case "projects": return ev.action === "delete" ? ROW_SOURCES : ["projects"];
    case "trash": return ev.action === "restore" ? ROW_SOURCES : [];
    case "boards": return ["boards", "columns", "cards"];
    case "cards": return ["cards"];
    case "memory": return ["memory"];
    case "roadmap": return ["roadmap"];
    case "sop": return ["sop"];
    case "notes": return ["notes"];
    case "docs": return ["docs", "cheatsheets"];
    case "drive": return ["drive"];
    case "settings": return ["abbreviations"];
    case "claude": return ev.action === "sync" ? [] : ["sessions", "marks"];
    case "devices": return ev.action === "delete" ? ["devices"] : [];
    case "skills": return ev.action === "sync" ? [] : ["skills"];
    default: return [];
  }
}

interface Loaded { rows: readonly unknown[]; capped: boolean }
interface Entry { gen: number; at: number; value: Loaded | null; loading: Promise<Loaded | null> | null }
interface Built { from: readonly (Loaded | null)[]; items: Prepared[]; capped: boolean }
interface Held {
  store: DataStore | null;
  entries: Map<SourceName, Entry>;
  built: Map<SearchKind, Built>;
  names: { from: Loaded; map: Map<string, string> } | null;
  unsubscribe: (() => void) | null;
  warned: Set<string>;
}
// >>> globalThis, not a module variable: the request proxy and the route handlers can be compiled
// into separate module graphs in ONE process (see lib/store/index.ts). One process, one held text.
const g = globalThis as unknown as { __phdSearch?: Held };
function held(): Held {
  return (g.__phdSearch ??= { store: null, entries: new Map(), built: new Map(), names: null, unsubscribe: null, warned: new Set() });
}
const entryOf = (h: Held, name: SourceName): Entry => {
  let e = h.entries.get(name);
  if (!e) { e = { gen: 0, at: 0, value: null, loading: null }; h.entries.set(name, e); }
  return e;
};

function drop(h: Held, names: readonly SourceName[]): void {
  for (const name of names) {
    const e = entryOf(h, name);
    // A read that started before the change may still be running: its answer must not be kept,
    // and the next search must not join it.
    e.gen += 1; e.value = null; e.at = 0; e.loading = null;
  }
}

/** Forget everything held (tests; the store factory being reset; an adding call of Claude's that broke, see `mcp/once.ts`). */
export function resetSearchCorpus(): void {
  const h = held();
  h.unsubscribe?.();
  g.__phdSearch = undefined;
}

async function read(store: DataStore, name: SourceName): Promise<Loaded> {
  const cap = SEARCH_CAPS[name];
  switch (name) {
    case "sessions": {
      // One more than the cap, to know whether older sessions were left out.
      const rows = await listSessions({ limit: cap + 1 });
      return { rows: rows.slice(0, cap), capped: rows.length > cap };
    }
    case "marks": {
      const rows = await store.listClaudeSessionMarks();
      return { rows: rows.slice(0, cap), capped: rows.length > cap };
    }
    case "devices": {
      const rows = await listDevices();          // newest seen first
      return { rows: rows.slice(0, cap), capped: rows.length > cap };
    }
    case "skills": return publishedSkillsForSearch(cap);
    default: return store.listForSearch(name, cap);
  }
}

/** The held rows of one source: fresh ones if they arrive before `late`, else what was held (may be null). */
async function ensure(h: Held, store: DataStore, name: SourceName, late: Promise<null>, now: number): Promise<Loaded | null> {
  const e = entryOf(h, name);
  if (e.value && now - e.at < HOLD_MS) return e.value;
  if (!e.loading) {
    const gen = e.gen;
    const p: Promise<Loaded | null> = read(store, name).then(
      (value) => {
        if (e.gen === gen) { e.value = value; e.at = Date.now(); }
        return value;
      },
      (err: unknown) => {
        // The reason is logged once per source, by NAME only: a store error can quote a query.
        if (!h.warned.has(name)) { h.warned.add(name); console.warn(`[search] could not read "${name}" (${err instanceof Error ? err.name : "error"}); searching without it.`); }
        return null;
      },
    ).finally(() => { if (e.loading === p) e.loading = null; });
    e.loading = p;
  }
  const stale = e.value;
  const got = await Promise.race([e.loading, late]);
  return got ?? stale;
}

function itemsOf(kind: SearchKind, src: readonly (Loaded | null)[]): SearchItem[] {
  const rows = <T,>(i: number): readonly T[] => (src[i]?.rows ?? []) as readonly T[];
  switch (kind) {
    case "project": return projectItems(rows(0));
    case "board": return boardItems(rows(0));
    case "card": return cardItems(rows(0), rows(1), rows(2));
    case "note": return noteItems(rows(0));
    case "doc": return docItems(rows(0));
    case "memory": return memoryItems(rows(0));
    case "roadmap": return roadmapItems(rows(0));
    case "sop": return sopItems(rows(0));
    case "cheatsheet": return cheatsheetItems(rows(0));
    case "abbreviation": return abbreviationItems(rows(0));
    case "file": return fileItems(rows(0));
    case "session": {
      const names = new Map<string, string>();
      for (const m of rows<{ sessionId: string; name: string | null }>(1)) if (m.name) names.set(m.sessionId, m.name);
      return sessionItems(rows<SessionRow>(0), names);
    }
    case "device": return deviceItems(rows<DeviceRow>(0));
    case "skill": return skillItems(rows<SkillRow>(0));
  }
}

export interface Corpus {
  items: Prepared[];
  /** Kinds this answer could not read in time (or at all). */
  missing: SearchKind[];
  /** Kinds that were read, but not whole: more rows than the cap, or bodies cut to fit the budget. */
  capped: SearchKind[];
  /** project id → name, for showing which project a hit belongs to. Empty when projects were not read. */
  projectNames: ReadonlyMap<string, string>;
}

/**
 * The searchable text, as of now. Never throws for a source that fails: that kind is `missing`.
 * `only`: read just these kinds (a search narrowed with `kinds=` must not pay for the others).
 */
export async function searchCorpus(opts: { only?: ReadonlySet<SearchKind>; deadlineMs?: number } = {}): Promise<Corpus> {
  const store = await getStore();
  let h = held();
  if (h.store !== store) {                       // the store was rebuilt (a test, a config reload): nothing held is its text
    resetSearchCorpus();
    h = held();
    h.store = store;
  }
  h.unsubscribe ??= subscribe((ev) => drop(held(), sourcesDroppedBy(ev)));

  const kinds = SEARCH_KINDS.filter((k) => !opts.only || !opts.only.size || opts.only.has(k));
  const wanted = new Set<SourceName>(["projects"]);
  for (const k of kinds) for (const s of KIND_SOURCES[k]) wanted.add(s);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.deadlineMs ?? DEADLINE_MS); });
  const now = Date.now();
  const got = new Map<SourceName, Loaded | null>();
  try {
    await Promise.all([...wanted].map(async (name) => { got.set(name, await ensure(h, store, name, late, now)); }));
  } finally { clearTimeout(timer); }

  const out: Corpus = { items: [], missing: [], capped: [], projectNames: new Map() };
  for (const kind of kinds) {
    const from = KIND_SOURCES[kind].map((s) => got.get(s) ?? null);
    if (from.some((v, i) => v === null && !OPTIONAL.has(KIND_SOURCES[kind][i]))) { out.missing.push(kind); continue; }
    let b = h.built.get(kind);
    if (!b || b.from.length !== from.length || b.from.some((v, i) => v !== from[i])) {
      const fitted = fitBodies(itemsOf(kind, from), BODY_BUDGET);
      b = { from, items: fitted.items.map(prepare), capped: fitted.shortened || from.some((v, i) => Boolean(v?.capped) && !OPTIONAL.has(KIND_SOURCES[kind][i])) };
      h.built.set(kind, b);
    }
    if (b.capped) out.capped.push(kind);
    for (const it of b.items) out.items.push(it);
  }

  const projects = got.get("projects") ?? null;
  if (projects) {
    if (h.names?.from !== projects) {
      const map = new Map<string, string>();
      for (const p of projects.rows as readonly { id: string; name: string }[]) map.set(p.id, plain(p.name, TITLE_READ) || "Untitled project");
      h.names = { from: projects, map };
    }
    out.projectNames = h.names.map;
  }
  return out;
}
