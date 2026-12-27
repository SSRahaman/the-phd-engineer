import { isSearchKind, type SearchKind } from "@/lib/search/rank";
import { KIND_LABEL } from "@/lib/search/sources";
import { fold } from "@/lib/search/text";

/**
 * Everything the command palette DECIDES, without React or a browser: which rows are shown and in
 * which order, where the selection moves on a key, which key opens it, what is remembered, and
 * how an excerpt is cut into marked and unmarked pieces. `CommandPalette.tsx` only draws this.
 *
 * >>> WHY it is its own file: this machine has no browser to look at the palette in. What can be
 * proven without one is proven here, by `test/paletteModel.test.ts`.
 *
 * >>> RULE: the order of `rows` IS the order on screen. The arrow keys walk the array, so a row
 * can never be reachable by eye and not by keyboard, or the other way round.
 * >>> RULE: a row's `href` is a path inside this app (`isAppPath`). The server builds a hit's link
 * from ids, but the palette also reads links back from the browser's storage (the recent list),
 * and storage is something any script on the page, or a person, can have written.
 */

export type Range = readonly [start: number, end: number];
export interface Excerpt { text: string; ranges: readonly Range[] }

/** A search hit as `GET /api/search` sends it (only what the palette reads). */
export interface PaletteHit {
  kind: string;
  id: string;
  ref: string | null;
  title: Excerpt;
  snippet: Excerpt | null;
  projectName: string | null;
  url: string;
}
export interface NavEntry { href: string; label: string }

export interface PaletteRow {
  /** Unique in one list: it is the option's DOM id suffix and its React key. */
  key: string;
  /** The heading this row sits under. Rows with the same group are next to each other. */
  group: string;
  href: string;
  title: Excerpt;
  /** A second, quieter line: the excerpt of a hit. */
  snippet: Excerpt | null;
  /** Shown at the end of the row: the ref and the project of a hit. */
  detail: string;
  /** What a recent entry needs to be shown again. */
  kind: SearchKind | "page";
}

/** What is kept of an opened row, in the browser's storage. */
export interface Recent { href: string; label: string; detail: string; kind: SearchKind | "page" }

export const RECENT_KEY = "phd.palette.recent";
export const RECENT_MAX = 6;
/** "Go to" rows shown while a query is typed. All of them are shown when nothing is typed. */
export const PAGES_WHILE_TYPING = 3;
const LABEL_MAX = 140;
const DETAIL_MAX = 80;

/**
 * A path inside this app: starts with ONE slash, and holds nothing that could make a browser
 * leave the origin (a second slash, a backslash, a control character, a scheme).
 */
export function isAppPath(href: unknown): href is string {
  if (typeof href !== "string" || href.length === 0 || href.length > 600) return false;
  if (href[0] !== "/" || href[1] === "/" || href[1] === "\\") return false;
  for (const ch of href) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c === 0x7f || ch === "\\") return false;
  }
  return true;
}

const plainExcerpt = (text: string): Excerpt => ({ text, ranges: [] });
const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** The pages of the app whose name matches what is typed: starts-with first, then contains. */
export function pageRows(nav: readonly NavEntry[], query: string): PaletteRow[] {
  const q = fold(query).trim();
  const row = (n: NavEntry): PaletteRow => ({ key: `page:${n.href}`, group: "Go to", href: n.href, title: plainExcerpt(n.label), snippet: null, detail: "", kind: "page" });
  const pages = nav.filter((n) => isAppPath(n.href));
  if (!q) return pages.map(row);
  const starts = pages.filter((n) => fold(n.label).startsWith(q));
  const inside = pages.filter((n) => !fold(n.label).startsWith(q) && fold(n.label).includes(q));
  return [...starts, ...inside].slice(0, PAGES_WHILE_TYPING).map(row);
}

/**
 * Hits, grouped by kind. The GROUPS are in the order of their best hit (the server ranked the
 * list), and inside a group the server's order is kept. So the first row is always the best hit.
 */
export function hitRows(hits: readonly PaletteHit[]): PaletteRow[] {
  const order: SearchKind[] = [];
  const by = new Map<SearchKind, PaletteRow[]>();
  const seen = new Set<string>();
  for (const h of hits) {
    if (!isSearchKind(h.kind) || !isAppPath(h.url) || typeof h.id !== "string") continue;
    const key = `${h.kind}:${h.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!by.has(h.kind)) { by.set(h.kind, []); order.push(h.kind); }
    const detail = [h.ref ? `#${h.ref}` : "", h.projectName ?? ""].filter(Boolean).join(" · ");
    by.get(h.kind)!.push({ key, group: KIND_LABEL[h.kind][1], href: h.url, title: h.title, snippet: h.snippet, detail: cut(detail, DETAIL_MAX), kind: h.kind });
  }
  return order.flatMap((k) => by.get(k)!);
}

export function recentRows(recents: readonly Recent[]): PaletteRow[] {
  return recents.map((r) => ({
    key: `recent:${r.href}`, group: "Recent", href: r.href, title: plainExcerpt(r.label), snippet: null,
    detail: r.kind === "page" ? r.detail : [KIND_LABEL[r.kind][0], r.detail].filter(Boolean).join(" · "), kind: r.kind,
  }));
}

/**
 * The rows for one state of the palette.
 * Nothing typed: what was opened lately, then every page. Typed: matching pages, then the hits.
 */
export function buildRows(input: { query: string; hits: readonly PaletteHit[]; nav: readonly NavEntry[]; recents: readonly Recent[] }): PaletteRow[] {
  if (!hasWords(input.query)) return [...recentRows(input.recents), ...pageRows(input.nav, "")];
  return [...pageRows(input.nav, input.query), ...hitRows(input.hits)];
}

/** True when the text holds something to search for (a letter or a digit). The route has the same rule. */
export function hasWords(query: string): boolean {
  return /[\p{L}\p{N}]/u.test(query);
}

/** Group headings with the index of each group's first row, for drawing. */
export function groupsOf(rows: readonly PaletteRow[]): { group: string; from: number; to: number }[] {
  const out: { group: string; from: number; to: number }[] = [];
  rows.forEach((r, i) => {
    const last = out[out.length - 1];
    if (last && last.group === r.group) last.to = i + 1;
    else out.push({ group: r.group, from: i, to: i + 1 });
  });
  return out;
}

export type MoveKey = "ArrowDown" | "ArrowUp" | "Home" | "End" | "PageDown" | "PageUp";
const PAGE = 8;
export function isMoveKey(key: string): key is MoveKey {
  return key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End" || key === "PageDown" || key === "PageUp";
}
/**
 * Where the selection goes. Up and Down wrap around (the list is short and the input never
 * loses focus); the page keys and Home/End stop at the ends. An empty list has no selection.
 */
export function move(active: number, count: number, key: MoveKey): number {
  if (count <= 0) return -1;
  const at = active < 0 || active >= count ? -1 : active;
  switch (key) {
    case "ArrowDown": return at < 0 ? 0 : (at + 1) % count;
    case "ArrowUp": return at < 0 ? count - 1 : (at - 1 + count) % count;
    case "Home": return 0;
    case "End": return count - 1;
    case "PageDown": return Math.min(count - 1, Math.max(at, 0) + PAGE);
    case "PageUp": return Math.max(0, (at < 0 ? count : at) - PAGE);
  }
}

export interface KeyLike { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }
/**
 * Is this the key that opens the palette? Cmd K on a Mac, Ctrl K everywhere else — exactly one
 * of the two.
 *
 * >>> WHY not "either": on a Mac, Ctrl K in a text field deletes to the end of the line. A person
 * editing a note there must keep that; Cmd K is the platform's own key for this.
 */
export function isOpenShortcut(e: KeyLike, mac: boolean): boolean {
  if (e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
/** How the shortcut is written for a person. In words, never a glyph (ui-spec: `Kbd`). */
export const shortcutLabel = (mac: boolean): string => (mac ? "Cmd K" : "Ctrl K");

/** A new recent list after `row` was opened: newest first, one entry per link, bounded. */
export function pushRecent(list: readonly Recent[], row: PaletteRow): Recent[] {
  if (!isAppPath(row.href)) return [...list];
  const label = cut(row.title.text.trim(), LABEL_MAX);
  if (!label) return [...list];
  // A recent row that is opened again keeps what it already says about itself.
  const was = list.find((r) => r.href === row.href);
  const entry: Recent = row.group === "Recent" && was ? was : { href: row.href, label, detail: cut(row.detail, DETAIL_MAX), kind: row.kind };
  return [entry, ...list.filter((r) => r.href !== row.href)].slice(0, RECENT_MAX);
}

/**
 * The recent list as read back from storage. Anything that is not exactly the shape written by
 * `pushRecent` is dropped, entry by entry: storage is not ours alone.
 */
export function readRecents(raw: string | null | undefined): Recent[] {
  if (!raw || raw.length > 20_000) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const out: Recent[] = [];
  const seen = new Set<string>();
  for (const v of data) {
    if (out.length >= RECENT_MAX) break;
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    if (!isAppPath(r.href) || seen.has(r.href)) continue;
    if (typeof r.label !== "string" || !r.label.trim() || r.label.length > LABEL_MAX) continue;
    if (typeof r.detail !== "string" || r.detail.length > DETAIL_MAX) continue;
    if (r.kind !== "page" && !isSearchKind(r.kind)) continue;
    seen.add(r.href);
    out.push({ href: r.href, label: r.label, detail: r.detail, kind: r.kind });
  }
  return out;
}

export interface Segment { text: string; mark: boolean }
/**
 * An excerpt as pieces to draw: marked ones go in <mark>, the rest is plain text. The pieces
 * always join back to exactly `text`. A range that is out of bounds, empty, reversed or that
 * overlaps an earlier one is ignored: a wrong highlight must never hide or repeat a character.
 */
export function segments(e: Excerpt): Segment[] {
  const text = e.text;
  const ranges = (Array.isArray(e.ranges) ? e.ranges : [])
    .filter((r) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[1] > r[0] && r[1] <= text.length)
    .slice().sort((a, b) => a[0] - b[0]);
  const out: Segment[] = [];
  let at = 0;
  for (const [s, end] of ranges) {
    if (s < at) continue;
    if (s > at) out.push({ text: text.slice(at, s), mark: false });
    out.push({ text: text.slice(s, end), mark: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

/** What a screen reader is told when the list changes. One sentence, no punctuation games. `failed`: the message on the screen, or "". */
export function announce(state: { query: string; loading: boolean; failed: string; total: number; shown: number; partial: boolean }): string {
  if (!hasWords(state.query)) return "";
  if (state.loading) return "";
  if (state.failed) return state.failed;
  if (state.shown === 0) return "No results.";
  const n = `${state.total} ${state.total === 1 ? "result" : "results"}`;
  const more = state.total > state.shown ? `, the best ${state.shown} shown` : "";
  return `${n}${more}.${state.partial ? " Some results may be missing." : ""}`;
}

/**
 * May Enter open this row right now?
 *
 * >>> WHY: while the answer for what is typed is still on its way, the hits on screen belong to
 * the PREVIOUS words. Enter pressed in that moment would open something the person did not ask
 * for. A page row is matched in the browser from the words as they are now, so it is never stale.
 */
export function opensNow(row: PaletteRow, stale: boolean): boolean {
  return !stale || row.kind === "page";
}

const kindNames = (kinds: unknown): string => {
  if (!Array.isArray(kinds)) return "";
  const names = [...new Set(kinds.filter(isSearchKind).map((k) => KIND_LABEL[k][1]))];
  return names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");
};

/**
 * One line under the results when the answer is not the whole truth: which kinds could not be
 * read just now, and which were only searched in part. Empty when the answer is complete.
 *
 * >>> RULE: an incomplete answer never looks like a complete one. "No results" next to a source
 * that failed would read as "it does not exist".
 */
export function gapNote(answer: { partial: boolean; missing?: unknown; capped?: unknown }): string {
  const missing = kindNames(answer.missing), capped = kindNames(answer.capped);
  const out: string[] = [];
  if (missing) out.push(`Not searched just now: ${missing}.`);
  if (capped) out.push(`Only the newest part was searched: ${capped}.`);
  if (out.length === 0 && answer.partial) out.push("Some results may be missing.");
  return out.join(" ");
}

/** Is this an Apple keyboard (Cmd, not Ctrl)? `platform` is the browser's own word for the machine. */
export function isMacPlatform(platform: unknown): boolean {
  return typeof platform === "string" && /^(mac|iphone|ipad|ipod)/i.test(platform.trim());
}

/**
 * The key as a move in the list, or null when it is not one HERE.
 *
 * >>> WHY Home and End are not always moves: focus never leaves the text field. With words in it,
 * Home and End belong to the caret (jump to the start of what you typed and fix a letter). With
 * the field empty there is no caret to move, so they go to the first and the last row.
 */
export function listKey(key: string, hasText: boolean): MoveKey | null {
  if (!isMoveKey(key)) return null;
  if (hasText && (key === "Home" || key === "End")) return null;
  return key;
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const readExcerpt = (v: unknown, max: number): Excerpt | null => {
  if (!v || typeof v !== "object") return null;
  const e = v as { text?: unknown; ranges?: unknown };
  if (!isText(e.text, max)) return null;
  return { text: e.text, ranges: Array.isArray(e.ranges) ? (e.ranges as Range[]) : [] };
};

/** What the palette keeps of one answer from `GET /api/search`. */
export interface PaletteAnswer { hits: PaletteHit[]; total: number; partial: boolean; note: string }

/**
 * The body of `GET /api/search`, read field by field. A hit that is not shaped like a hit is
 * dropped; nothing here throws.
 *
 * >>> WHY so careful with our own server's answer: this is the one place where text written by
 * anyone in the workspace (a card title, a session name) becomes rows on every screen. The rows
 * are drawn as text and their links are checked by `hitRows`; this keeps the shapes honest, so a
 * future change on the server shows up as a missing row and not as a crash in the shell.
 */
export function readAnswer(body: unknown): PaletteAnswer {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const hits: PaletteHit[] = [];
  for (const v of Array.isArray(b.hits) ? b.hits.slice(0, 50) : []) {
    if (!v || typeof v !== "object") continue;
    const h = v as Record<string, unknown>;
    const title = readExcerpt(h.title, 400);
    if (!title || !title.text.trim() || !isText(h.kind, 40) || !isText(h.id, 400) || !isText(h.url, 600)) continue;
    hits.push({
      kind: h.kind, id: h.id, url: h.url, title,
      snippet: readExcerpt(h.snippet, 600),
      ref: isText(h.ref, 80) && h.ref ? h.ref : null,
      projectName: isText(h.projectName, 200) && h.projectName ? h.projectName : null,
    });
  }
  const total = typeof b.total === "number" && Number.isFinite(b.total) ? Math.max(Math.floor(b.total), hits.length) : hits.length;
  const partial = b.partial === true;
  return { hits, total, partial, note: gapNote({ partial, missing: b.missing, capped: b.capped }) };
}
