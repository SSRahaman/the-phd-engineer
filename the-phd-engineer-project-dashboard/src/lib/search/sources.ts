import type {
  Abbr, Board, BoardColumn, Card, Cheatsheet, Doc, DriveNode, MemoryEntry, Note, Project, RoadmapItem, SopStep,
} from "@/lib/store/types";
import type { SearchItem, SearchKind } from "./rank";
import { cut, plain } from "./text";

/**
 * Stored things → search items. One function per kind; all of them pure (rows in, items out), so
 * every rule here is tested without a store.
 *
 * >>> RULE: `plain()` is the ONLY way stored text enters an item. Titles and bodies are written by
 * people, by Claude and by synced machines; some hold HTML (a document note), some hold control
 * characters. Nothing here hands a raw stored string on.
 * >>> RULE: `url` is built HERE from ids, never taken from a stored field. An address that came out
 * of a row could point anywhere; one assembled from an encoded id can only point into this app.
 * >>> RULE: a thing that cannot be opened is not listed. A card whose column or board is unknown
 * (the board was beyond the read's limit) has no address, so it is skipped rather than shown as
 * a result that leads nowhere.
 */

/** A body is searched up to here (design, section 1). */
export const BODY_MAX = 4000;
/** A title is read up to here before it is matched; what a result SHOWS is cut later (`TITLE_MAX`). */
export const TITLE_READ = 300;
/** Extra, short text added after a body (tags, a status): always searchable, even under a full body. */
const EXTRA_MAX = 300;

const enc = encodeURIComponent;
const text = (raw: unknown, max = BODY_MAX): string => plain(raw, max);
const title = (raw: unknown, fallback: string): string => plain(raw, TITLE_READ) || fallback;
const ref = (raw: unknown): string | null => {
  const s = plain(raw, 40).replace(/^#/, "");
  return s || null;
};
/** Body first, short extras after it, so an excerpt starts with what the person wrote. */
function body(main: unknown, ...extras: unknown[]): string {
  const extra = cut(extras.map((e) => plain(e, EXTRA_MAX)).filter(Boolean).join(" · "), EXTRA_MAX);
  const head = text(main);
  return head && extra ? `${head} · ${extra}` : head || extra;
}
const tagText = (tags: unknown): string =>
  Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string").slice(0, 20).map((t) => `#${t}`).join(" ") : "";
/** The first line that has any text — what a list shows for a thing that has no title of its own. */
function firstLine(raw: unknown): string {
  const s = typeof raw === "string" ? raw.slice(0, 2000) : "";
  for (const line of s.split(/\r?\n/)) {
    const t = plain(line.replace(/^#{1,6}\s+/, ""), TITLE_READ);
    if (t) return t;
  }
  return "";
}
/** A title taken from the text itself, and a body only when the text says more than the title. */
function titled(raw: unknown, fallback: string): { title: string; body: string } {
  const t = firstLine(raw);
  const all = text(raw);
  return { title: t || fallback, body: all === t ? "" : all };
}

const projectTab = (projectId: string, tab: string, sub?: string): string =>
  `/projects/${enc(projectId)}?tab=${tab}${sub ? `&sub=${sub}` : ""}`;

export function projectItems(rows: readonly Project[]): SearchItem[] {
  return rows.map((p) => ({
    kind: "project", id: p.id, ref: ref(p.ref), title: title(p.name, "Untitled project"),
    body: body(p.description, p.slug, p.framework, p.repoUrl, p.githubUrl, p.gitlabUrl),
    projectId: null, url: `/projects/${enc(p.id)}`, updatedAt: p.updatedAt ?? null,
  }));
}

export function boardItems(rows: readonly Board[]): SearchItem[] {
  return rows.map((b) => ({
    kind: "board", id: b.id, ref: null, title: title(b.title, "Untitled board"), body: "",
    projectId: b.projectId ?? null, url: `/boards/${enc(b.id)}`, updatedAt: b.updatedAt ?? null,
  }));
}

/** card → column → board. The board gives the address and the project. */
export function cardItems(cards: readonly Card[], columns: readonly BoardColumn[], boards: readonly Board[]): SearchItem[] {
  const boardOf = new Map(boards.map((b) => [b.id, b]));
  const columnOf = new Map(columns.map((c) => [c.id, c]));
  const out: SearchItem[] = [];
  for (const c of cards) {
    const column = columnOf.get(c.columnId);
    const board = column ? boardOf.get(column.boardId) : undefined;
    if (!column || !board) continue;
    out.push({
      kind: "card", id: c.id, ref: ref(c.ref), title: title(c.title, "Untitled card"),
      body: body(c.body, tagText(c.tags), column.title),
      projectId: board.projectId ?? null, url: `/boards/${enc(board.id)}?card=${enc(c.id)}`, updatedAt: c.updatedAt ?? null,
    });
  }
  return out;
}

export function noteItems(rows: readonly Note[]): SearchItem[] {
  return rows.map((n) => ({
    kind: "note", id: n.id, ref: null, title: title(n.title, "Untitled note"), body: body(n.content, tagText(n.tags)),
    projectId: n.projectId, url: projectTab(n.projectId, "knowledge", "notes"), updatedAt: n.updatedAt ?? null,
  }));
}

export function docItems(rows: readonly Doc[]): SearchItem[] {
  return rows.map((d) => ({
    kind: "doc", id: d.id, ref: null, title: title(d.title, "Untitled doc"), body: body(d.content),
    projectId: d.projectId, url: `${projectTab(d.projectId, "knowledge", "docs")}&page=${enc(d.id)}`, updatedAt: d.updatedAt ?? null,
  }));
}

/** >>> RULE: an entry with a deletion time is never listed, whatever the read returned. */
export function memoryItems(rows: readonly MemoryEntry[]): SearchItem[] {
  return rows.filter((m) => !m.deletedAt).map((m) => ({
    kind: "memory", id: m.id, ref: null, ...titled(m.content, "Memory entry"),
    projectId: m.projectId, url: projectTab(m.projectId, "knowledge", "memory"), updatedAt: m.createdAt ?? null,
  }));
}

export function roadmapItems(rows: readonly RoadmapItem[]): SearchItem[] {
  return rows.map((r) => ({
    kind: "roadmap", id: r.id, ref: null, title: title(r.title, "Untitled roadmap item"), body: body(r.detail, r.status),
    projectId: r.projectId, url: projectTab(r.projectId, "knowledge", "roadmap"), updatedAt: r.createdAt ?? null,
  }));
}

export function sopItems(rows: readonly SopStep[]): SearchItem[] {
  return rows.map((s) => ({
    kind: "sop", id: s.id, ref: null, ...titled(s.text, "SOP step"),
    projectId: s.projectId, url: projectTab(s.projectId, "sop"), updatedAt: s.createdAt ?? null,
  }));
}

export function cheatsheetItems(rows: readonly Cheatsheet[]): SearchItem[] {
  return rows.map((c) => ({
    kind: "cheatsheet", id: c.id, ref: null, title: title(c.library, "Cheat sheet"), body: body(c.content, c.version),
    projectId: c.projectId, url: projectTab(c.projectId, "code", "stack"), updatedAt: c.updatedAt ?? null,
  }));
}

export function abbreviationItems(rows: readonly Abbr[]): SearchItem[] {
  return rows.map((a) => ({
    kind: "abbreviation", id: a.id, ref: null, title: title(a.key, "Abbreviation"), body: body(a.value),
    projectId: null, url: "/abbreviations", updatedAt: a.createdAt ?? null,
  }));
}

export function fileItems(rows: readonly DriveNode[]): SearchItem[] {
  return rows.map((n) => ({
    kind: "file", id: n.id, ref: null, title: title(n.name, "Untitled"), body: n.kind === "folder" ? "Folder" : "",
    projectId: null, url: "/drive", updatedAt: n.updatedAt ?? null,
  }));
}

/** What search needs of a Claude session — a subset of `ClaudeSession`, so a test needs no store. */
export interface SessionRow {
  id: string; projectId: string | null; title: string | null; cwd: string | null; gitBranch: string | null;
  deviceName: string | null; lastActivityAt: string;
}
/** `names`: the name a person gave a session (session id → name). The name wins over the first thing asked. */
export function sessionItems(rows: readonly SessionRow[], names: ReadonlyMap<string, string>): SearchItem[] {
  return rows.map((s) => {
    const name = plain(names.get(s.id), TITLE_READ);
    const asked = firstLine(s.title);
    return {
      kind: "session", id: s.id, ref: null, title: name || asked || "Claude session",
      body: body(name ? asked : "", s.cwd, s.gitBranch, s.deviceName),
      projectId: s.projectId ?? null, url: `/sessions/${enc(s.id)}`, updatedAt: s.lastActivityAt ?? null,
    };
  });
}

export interface DeviceRow { id: string; name: string; hostname: string | null; platform: string | null; lastSeenAt: string }
export function deviceItems(rows: readonly DeviceRow[]): SearchItem[] {
  return rows.map((d) => ({
    kind: "device", id: d.id, ref: null, title: title(d.name, "Device"), body: body("", d.hostname, d.platform),
    projectId: null, url: "/devices", updatedAt: d.lastSeenAt ?? null,
  }));
}

/** A PUBLISHED skill, with its published version's text (see `publishedSkillsForSearch`). */
export interface SkillRow { name: string; title: string; description: string; tags: string[]; updatedAt: string }
export function skillItems(rows: readonly SkillRow[]): SearchItem[] {
  return rows.map((s) => {
    const name = title(s.name, "skill");
    const shown = plain(s.title, TITLE_READ);
    return {
      kind: "skill", id: s.name, ref: null, title: name,
      body: body(s.description, shown && shown !== name ? shown : "", tagText(s.tags)),
      projectId: null, url: `/skills/${enc(s.name)}`, updatedAt: s.updatedAt ?? null,
    };
  });
}

/**
 * Keep one kind's bodies inside a budget of characters.
 * >>> WHY: the held text lives in the instance's memory, and a small instance has 512 MB for
 * everything. Titles are always kept whole; when a kind's bodies add up to more than `budget`,
 * EVERY body of that kind is cut to the same shorter length (never under `floor`), so no item
 * loses its text altogether and the answer can say the kind was shortened.
 */
export function fitBodies(items: SearchItem[], budget: number, floor = 200): { items: SearchItem[]; shortened: boolean } {
  let total = 0;
  for (const it of items) total += it.body.length;
  if (total <= budget) return { items, shortened: false };
  const each = Math.max(floor, Math.floor(budget / Math.max(items.length, 1)));
  return { items: items.map((it) => (it.body.length > each ? { ...it, body: cut(it.body, each) } : it)), shortened: true };
}

/** The kinds, with the words a person reads for each (one and many). The palette and `phd_search` share them. */
export const KIND_LABEL: Record<SearchKind, [one: string, many: string]> = {
  project: ["Project", "Projects"], board: ["Board", "Boards"], card: ["Card", "Cards"], note: ["Note", "Notes"],
  doc: ["Doc", "Docs"], memory: ["Memory", "Memory"], roadmap: ["Roadmap item", "Roadmap"], sop: ["SOP step", "SOP"],
  cheatsheet: ["Cheat sheet", "Cheat sheets"], abbreviation: ["Abbreviation", "Abbreviations"], file: ["File", "Files"],
  session: ["Session", "Sessions"], device: ["Device", "Devices"], skill: ["Skill", "Skills"],
};
