import "server-only";
import { getDocStore, getObjectStore, getStore } from "./store";
import { CLAUDE_SESSIONS, PROMPT_DRAFTS, RATE_LIMITS, SETTINGS, claudeParts, claudeTurns } from "./store/collections";
import { compareStrings, type DocRow, type DocStore } from "./store/docs";
import type { Row } from "./store/rows";
import { subscribe } from "./live";
import {
  ATTACHMENT_ID, attachmentUrl, deleteAttachment, getAttachment, getFileSettings, listAttachments, reconcileAttachments, setAttachmentProject,
  type Attachment,
} from "./attachments";
import { MAX_INDEXED_ATTACHMENTS, SESSION_ID, sweepClaims, type SessionDoc } from "./claude/sync";
import { cleanBin } from "./bin";
import { faultLine } from "./fmt";
import { dashboardRevision } from "./runtime";
import { eachLimit } from "./skills/pool";
import { textWords } from "./sanitize";
import { words } from "./search/words";
import { sweepSkills, type SkillsSweepReport } from "./skills/gc";
import { readDriveFile } from "./storeFile";
import type { DataStore, DoneBy } from "./store/types";
import type { Principal } from "./auth/principal";
import { withAdders } from "./whoDidIt";
import {
  filterFiles, inferProject, isUnused, sumOf, withPlaces,
  type FileFilter, type FileInfoList, type FileKind, type FilePlaces, type FileRow, type ListedFile, type UsedIn,
} from "./fileList";

/**
 * FILES — one list of everything that was ever uploaded, wherever it came in:
 *   attachment  pasted / dropped into a prompt, a card, a note — or into Claude Code itself
 *   asset       a project's logo, icons and images
 *   drive       a file in the workspace Drive
 *
 * >>> WHY one list: the owner asked to see every uploaded file and delete what is not needed.
 * Three separate screens with three different delete rules is how files get forgotten.
 *
 * >>> "Used" has ONE definition, computed here (`usageIndex`) and shared by the Files page, a
 * person's delete and the daily housekeeping: an attachment is used when its URL appears in ANY
 * saved content — every table of the workspace (the bin included), the documents kept in the
 * object store, the requests that are not sent yet, and the turns of every Claude Code session
 * still stored. Assets and Drive files are things a person placed deliberately — they are not
 * judged "unused" and are never auto-removed.
 * >>> Deleting is asymmetric on purpose: an asset or Drive file goes to the BIN (restorable);
 * an attachment is deleted for good — it is a copy of something that was pasted, and the content
 * that shows it is the thing worth keeping.
 */

/* ── where is each attachment shown? ──────────────────────────────────────────────────── */

const UPLOAD_REF = /\/api\/uploads\/([A-Za-z0-9_-]{6,80}\.(?:png|jpe?g|gif|webp|svg))/g;

const short = (s: string | null | undefined, n = 60): string => {
  const t = textWords(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t || "(untitled)";
};
/** The first words of something without a title. Its page does not show the signs of the format, so neither does its name. */
const opening = (v: unknown, n?: number): string => short(words(v, 200), n);

/**
 * The scan could not read everything, so it cannot say what is unused. Whatever was about to be
 * deleted on its strength is not.
 */
export class UsageUnknown extends Error {
  constructor(where: string, cause: unknown) {
    super(`Could not check where files are still shown — reading ${where} failed (${cause instanceof Error ? cause.message : String(cause)}). Nothing was deleted; try again in a minute.`);
    this.name = "UsageUnknown";
  }
}

type Places = ReadonlyMap<string, UsedIn[]>;
/** Where each attachment is shown, and the title of every Claude Code session that was looked through. */
export interface Usage { places: Places; titles: ReadonlyMap<string, string | null> }
/** There is no pasted file, so there was nothing to look up. */
const NO_USAGE: Usage = { places: new Map(), titles: new Map() };
const g = globalThis as unknown as {
  __phdFileUsage?: { at: number; places: Places }; __phdFileUsageWatch?: boolean;
  /** bumped whenever content changes — a scan that started before a bump does not become the remembered answer */
  __phdFileUsageGen?: number;
  /** the scan running now, and the one queued behind it for everyone who asks meanwhile */
  __phdUsageRunning?: Promise<Usage>; __phdUsageNext?: Promise<Usage>;
};

/*
  The remembered answer (`rememberedUsage`) is dropped the moment any content that can show a file
  changes — on this instance or (through the live relay) any other. Without this, someone who took a
  picture out of a card and then deletes the file would be told for half a minute that the card shows it.
*/
const CONTENT_AREAS = new Set(["projects", "cards", "notes", "docs", "memory", "sop", "log", "boards", "trash", "roadmap", "drive", "claude", "settings"]);
function watchContent(): void {
  if (g.__phdFileUsageWatch) return;
  g.__phdFileUsageWatch = true;
  subscribe((ev) => { if (CONTENT_AREAS.has(ev.area)) forgetUsage(); });
}

/** Start a scan; its answer is remembered only if no content changed while it ran. */
function startScan(): Promise<Usage> {
  const gen = g.__phdFileUsageGen ?? 0;
  const at = Date.now();
  const run: Promise<Usage> = scanUsage()
    .then((usage) => {
      if ((g.__phdFileUsageGen ?? 0) === gen) g.__phdFileUsage = { at, places: usage.places };
      return usage;
    })
    .finally(() => { if (g.__phdUsageRunning === run) g.__phdUsageRunning = undefined; });
  g.__phdUsageRunning = run;
  return run;
}

/**
 * Where each attachment is shown. One that has no entry is shown nowhere.
 * >>> RULE: every caller gets a scan that BEGAN AFTER it asked. "Unused" deletes a file for good, so a
 * text saved a second ago must count. No remembered answer can promise that: product docs, feature notes
 * and prompt templates are saved without a live event, and another server's event may come late or never
 * (#card1368).
 * >>> ONE SCAN AT A TIME per instance, shared: callers that arrive while a scan runs wait for the next,
 * which all of them share — the scan reads the whole workspace, and twenty-five people (or one
 * script) opening Files at once must cost two, not twenty-five.
 * >>> Throws `UsageUnknown` when any part of the workspace could not be read. A listing that failed
 * is NOT an empty listing: treating it as one is how every image of a project gets deleted after
 * one transient error.
 */
export async function usageIndex(): Promise<Usage> {
  watchContent();
  const running = g.__phdUsageRunning;
  if (!running) return startScan();
  g.__phdUsageNext ??= running.then(() => undefined, () => undefined).then(() => {
    g.__phdUsageNext = undefined;
    return g.__phdUsageRunning ?? startScan();   // one started since then also started after these callers asked
  });
  return g.__phdUsageNext;
}

/**
 * The places of the last scan while they are still current (no content changed since, under 30 s old), else null.
 * >>> RULE: good only to say that a file IS used, which deletes nothing. See `usageIndex`.
 */
function rememberedUsage(): Places | null {
  const kept = g.__phdFileUsage;
  return kept && Date.now() - kept.at < 30_000 ? kept.places : null;
}

export function forgetUsage(): void {
  g.__phdFileUsage = undefined;
  g.__phdFileUsageGen = (g.__phdFileUsageGen ?? 0) + 1;
}

/*
  WHAT IS READ — every place an image URL can be saved, because "unused" is only true if ALL of
  them were looked at:
    1. every table of the data store, every row, every text column — cards and their history and
       feedback, notes, docs, memory (removed entries too: they can be restored), SOP, the whole
       log, roadmap, cheatsheets, connection notes, groups, shortcuts, and the bin's snapshots
       (a restored card must come back with its pictures). A table added later is read too; what
       holds no text at all is left out (`NOT_CONTENT`, `NO_TEXT`);
    2. documents kept in the object store: project prompt templates, feature notes, the product
       (resource) docs, and every text file in the Drive, also those the bin can bring back: a text that was
       replaced goes there (#card1581);
    3. Claude Code sessions: the images each one's turns show (see `attachmentIds` in claude/sync.ts);
    4. requests that people write on the Prompt tab and have not sent yet (#card1571).

  WHAT IT COSTS (Firestore): one document read per row — tables, sessions and requests are walked by
  document id (`rawReadAfter`, `afterId`), each page starting after the last id of the one before,
  so nothing is read twice and no skipped row is billed. Plus one object read per template,
  feature-notes file, product doc and Drive text file, in the Drive or in the bin — at most the first MAX_TEXT_BYTES of each —,
  one read per Claude session (and its turns once, for a session synced before its image list was
  kept). Several are read side by side (`READS_AT_ONCE`, `TEXTS_AT_ONCE`), and no more than that is
  in memory at a time. It runs once a day (housekeeping, and only when some file is old enough to be
  removed), before a delete of a file that exists (not when the remembered answer already shows every
  named file in use), and each time someone opens Files or comes back to it.
  >>> RESTRICTION: a file reference past the first MAX_TEXT_BYTES of a text file does not count
  as a use. A Drive file can be up to 32 MB, read once per scan; a markdown file that shows a
  pasted image tens of megabytes in is not a case worth that.
*/

/** Never opened by the scan: counters hold numbers, the next two credentials, the last the names of asset folders. */
const NOT_CONTENT = new Set(["counters", "api_keys", "forge_credentials", "project_folders"]);
/**
 * Columns the scan leaves behind: what the indexer worked out from the code (`cleanIndex`), so names, paths and
 * numbers. They are the largest there are, and Firestore bills every part of them.
 * >>> RULE: only a column that no person or Claude writes a text into. A picture shown there would be deleted.
 */
const NO_TEXT: Record<string, readonly string[]> = { projects: ["tree_json", "dep_json", "docs_json"] };
/** Rows per page. Smaller where one row can be large (a bin snapshot, a long doc). */
const PAGE: Record<string, number> = { projects: 100, trash: 50, project_notes: 100, project_docs: 200, project_cheatsheets: 100, cards: 500 };
const DEFAULT_PAGE = 1000;
/**
 * How many are read side by side: pages of rows (and the sessions), and stored texts.
 * >>> WHY not all: each is held in memory while it is searched, on a server of 512 MB, and one text can be 2 MB.
 */
const READS_AT_ONCE = 5;
const TEXTS_AT_ONCE = 8;
/** A listing that comes back this full may be cut short — and a cut-short listing cannot prove "unused". */
const LIST_MAX = 20_000;
const SESSION_PAGE = 200;
/** Smaller: one request can have 120,000 characters. */
const REQUEST_PAGE = 100;
const TURN_PAGE = 500;
/** How much of one stored text file the scan reads (see WHAT IT COSTS). */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

interface WholeTables { rawTables(): Promise<string[]>; rawReadAfter(table: string, after: string | null, limit: number, opts?: { omit?: readonly string[] }): Promise<Row[]> }

const text = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

/**
 * Every row of a table, each once: pages by key, each starting after the last key of the one before.
 * >>> WHY by key and not by offset: a row deleted before an offset slides the next page past a row
 * it never returns (whose images would then be deleted while it still shows them), and Firestore
 * bills every row an offset skips — ~N²/(2·page) reads for a table of N rows.
 */
async function* tableRows(store: WholeTables, table: string): AsyncGenerator<Row> {
  const page = PAGE[table] ?? DEFAULT_PAGE;
  for (let after: string | null = null; ; ) {
    const rows = await store.rawReadAfter(table, after, page, { omit: NO_TEXT[table] });
    for (const r of rows) yield r;
    if (rows.length < page) return;
    const last = text(rows[rows.length - 1].id ?? rows[rows.length - 1].name);
    if (!last || last === after) throw new Error(`${table} could not be read page by page (a row without a key)`);
    after = last;
  }
}

/** Every document of a collection, each once: by id, as `tableRows` does it. */
async function* documents<T extends object>(docs: DocStore, coll: string, page: number): AsyncGenerator<DocRow<T>> {
  for (let after = ""; ; ) {
    const rows = await docs.query<T>(coll, { afterId: after, limit: page });
    yield* rows;
    if (rows.length < page) return;
    after = rows[rows.length - 1].id;
  }
}

/** Where a row of `table` is shown, in the words of the Files page. Cards are resolved to their project after the scan. */
function placeOf(table: string, r: Row): UsedIn {
  const id = text(r.id);
  const projectId = text(r.project_id) || null;
  switch (table) {
    case "projects": return { type: "doc", id, label: `${short(text(r.name))} — overview`, projectId: id };
    case "project_notes": return { type: "note", id, label: short(text(r.title)), projectId };
    case "project_docs": return { type: "doc", id, label: short(text(r.title)), projectId };
    case "project_memory": return { type: "memory", id, label: `${opening(r.content)}${r.deleted_at ? " (removed)" : ""}`, projectId };
    case "project_sop": return { type: "sop", id, label: `SOP ${Number(r.position) + 1}: ${opening(r.text, 40)}`, projectId };
    case "project_log": return { type: "log", id, label: opening(r.action), projectId };
    case "project_roadmap": return { type: "roadmap", id, label: `Roadmap: ${short(text(r.title))}`, projectId };
    case "project_cheatsheets": return { type: "doc", id, label: `Cheatsheet: ${short(text(r.library))}`, projectId };
    case "app_connections": return { type: "doc", id, label: `Connection note: ${opening(r.note, 40)}`, projectId };
    case "trash": return { type: "bin", id, label: `Bin: ${short(text(r.label))}`, projectId };
    case "project_groups": return { type: "setting", id, label: `Project group: ${short(text(r.name))}`, projectId: null };
    case "abbreviations": return { type: "setting", id, label: `Shortcut $${short(text(r.key), 30)}`, projectId: null };
    case "cards": return { type: "card", id, label: `${r.ref ? `#${text(r.ref)} ` : ""}${short(text(r.title))}`, projectId: null };
    case "card_moves": return { type: "card", id, label: "card history", projectId: null };
    default: return { type: "doc", id, label: `${table.replace(/_/g, " ")} ${id}`, projectId };
  }
}

const isTextFile = (contentType: string, name: string): boolean =>
  /^(text\/|application\/json)/i.test(contentType) || /\.(md|markdown|txt)$/i.test(name);
const isDriveText = (r: Row): r is Row & { object_key: string } => r.kind === "file" && typeof r.object_key === "string" && isTextFile(text(r.content_type), text(r.name));
/** The files and folders of the Drive that an entry of the bin would bring back. None when its words are broken: nothing comes back from it. */
function driveRowsIn(snapshot: unknown): Row[] {
  try { return (JSON.parse(text(snapshot)) as Record<string, Row[]>).drive_nodes ?? []; } catch { return []; }
}

/** The uploads these texts show, each once. */
function shownIn(texts: readonly unknown[]): string[] {
  const ids = new Set<string>();
  for (const t of texts) if (typeof t === "string" && t.includes("/api/uploads/")) for (const m of t.matchAll(UPLOAD_REF)) ids.add(m[1]);
  return [...ids];
}

/** One place and what it shows. `card`: the card it belongs to, whose board says which project that is. */
interface Found { ids: string[]; place: UsedIn; card?: string }

async function scanUsage(): Promise<Usage> {
  // After a failure nothing new is read: the answer is lost, and every row is billed.
  let stopped = false;
  const step = async <T>(where: string, fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) { stopped = true; throw e instanceof UsageUnknown ? e : new UsageUnknown(where, e); }
  };

  /* 1. the data store */
  const store = (await step("the data store", () => getStore())) as DataStore & Partial<WholeTables>;
  if (typeof store.rawTables !== "function" || typeof store.rawReadAfter !== "function") throw new UsageUnknown("the data store", "it cannot be read table by table");
  const whole = store as DataStore & WholeTables;
  const projectName = new Map<string, string>();
  const boardProject = new Map<string, string | null>();
  const laneBoard = new Map<string, string>();
  const cardInfo = new Map<string, { label: string; lane: string }>();
  const textFiles: Array<{ key: string; what: string; driveId?: string; place: UsedIn }> = [], binnedTexts: typeof textFiles = [];
  const inTables = new Map<string, Found[]>();
  const readTable = (table: string) => step(`the ${table.replace(/_/g, " ")} table`, async () => {
    const found: Found[] = [];
    inTables.set(table, found);
    for await (const r of tableRows(whole, table)) {
      if (stopped) return;
      const id = text(r.id);
      if (table === "projects") projectName.set(id, text(r.name));
      else if (table === "boards") boardProject.set(id, text(r.project_id) || null);
      else if (table === "board_columns") laneBoard.set(id, text(r.board_id));
      else if (table === "cards") cardInfo.set(id, { label: placeOf(table, r).label, lane: text(r.column_id) });
      else if (table === "drive_nodes" && isDriveText(r)) {
        textFiles.push({ key: r.object_key, driveId: id, what: `the Drive file "${text(r.name)}"`, place: { type: "drive", id, label: `Drive: ${short(text(r.name))}`, projectId: null } });
      } else if (table === "trash" && r.kind === "drive") {
        for (const f of driveRowsIn(r.snapshot).filter(isDriveText)) binnedTexts.push({ key: f.object_key, what: `the Drive file "${text(f.name)}" in the bin`, place: placeOf(table, r) });
      }
      const ids = shownIn(Object.values(r));
      if (ids.length) found.push({ ids, place: placeOf(table, r), card: table === "cards" ? id : table === "card_moves" ? text(r.card_id) : undefined });
    }
  });

  /* 2. documents in the object store — at most the first MAX_TEXT_BYTES of each */
  const objects = getObjectStore();
  /** What each of these texts shows, in their order. */
  const readTexts = async (texts: ReadonlyArray<{ key: string; what: string; driveId?: string }>): Promise<string[][]> => {
    const found: string[][] = texts.map(() => []);
    await eachLimit([...texts.keys()], TEXTS_AT_ONCE, async (i) => {
      if (stopped) return;
      // >>> Always a bounded read: an uploaded text can be 30 MB, and many are read at once. >>> RULE: a Drive file that is edited
      // in this moment is read again. Without its words a picture in it would count as unused, and that is what deletes.
      const { key, what, driveId } = texts[i], head = (at: string) => objects.getHead(at, MAX_TEXT_BYTES);
      const buf = await step(what, async () => (driveId ? (await readDriveFile({ id: driveId, objectKey: key }, head))?.got ?? null : head(key)));
      if (buf) found[i] = shownIn([buf.toString("utf8")]);
    });
    return found;
  };
  const folders: Array<{ prefix: string; place: (rest: string) => UsedIn }> = [
    { prefix: "prompt-templates/", place: (rest) => { const [pid, app] = rest.replace(/\.json$/, "").split("__app-"); return { type: "doc", id: `prompt:${rest}`, label: `Prompt template — ${short(projectName.get(pid) ?? pid)}${app ? ` (${app})` : ""}`, projectId: projectName.has(pid) ? pid : null }; } },
    { prefix: "feature-docs/", place: (rest) => { const [pid, app] = rest.replace(/\.json$/, "").split("__"); return { type: "doc", id: `features:${rest}`, label: `Feature notes — ${short(projectName.get(pid) ?? pid)}${app ? ` (${app})` : ""}`, projectId: projectName.has(pid) ? pid : null }; } },
    { prefix: "gcp-docs/", place: (rest) => ({ type: "product", id: `resource:${rest}`, label: `Product doc: ${rest.replace(/\.md$/, "")}`, projectId: null }) },
  ];
  const stored: Array<{ key: string; what: string; place: () => UsedIn }> = [];
  let inStored: string[][] = [], inDrive: string[][] = [];
  const readStored = async () => {
    for (const { prefix, place } of folders) {
      const listed = await step(`the stored ${prefix.slice(0, -1)}`, async () => {
        const all = await objects.list(prefix, LIST_MAX);
        if (all.length >= LIST_MAX) throw new Error(`more than ${LIST_MAX} files`);
        return all;
      });
      for (const { key } of listed) stored.push({ key, what: key, place: () => place(key.slice(prefix.length)) });
    }
    inStored = await readTexts(stored);
  };

  /* 3. Claude Code sessions — walked by document id: unique, so no page can be all ties */
  const inSessions: Found[] = [];
  const titles = new Map<string, string | null>();
  const readSessions = () => step("the Claude Code sessions", async () => {
    const docs = await getDocStore();
    for await (const s of documents<SessionDoc>(docs, CLAUDE_SESSIONS, SESSION_PAGE)) {
      if (stopped) return;
      titles.set(s.id, s.title ?? null);
      inSessions.push({ ids: await sessionImages(docs, s), place: { type: "session", id: s.id, label: `Claude Code session: ${short(s.title)}`, projectId: s.projectId ?? null } });
    }
  });

  /* 4. requests that are not sent yet */
  const inRequests: Array<{ ids: string[]; projectId?: string }> = [];
  const readRequests = () => step("the unsent requests", async () => {
    for await (const { text: words, projectId } of documents<{ text: string; projectId?: string }>(await getDocStore(), PROMPT_DRAFTS, REQUEST_PAGE)) {
      if (stopped) return;
      inRequests.push({ ids: shownIn([words]), projectId });
    }
  });

  const tables = (await step("the list of tables", () => whole.rawTables())).filter((t) => t !== "trash" && !NOT_CONTENT.has(t));
  // The requests go first. A person puts one into a card and then empties it. Read after the cards, its picture could be missing from both.
  await eachLimit([readRequests, readSessions, readStored, ...tables.map((t) => () => readTable(t))], READS_AT_ONCE, (read) => read());
  /*
    >>> RULE: the bin is read when every other table has been. A row that is deleted while the scan runs
    moves into it. Read side by side, that row could be missing from both, and its pictures would count
    as unused. For the same reason the bin is read even when it was empty at the start.
  */
  await eachLimit([() => readTable("trash"), async () => { inDrive = await readTexts(textFiles); }], 2, (read) => read());
  const inBin = await readTexts(binnedTexts);

  /* Put together in one fixed order, whichever answer came first: the place a file names first must not change from one look to the next. */
  const places = new Map<string, UsedIn[]>();
  const add = ({ ids, place }: Found) => { for (const id of ids) { const list = places.get(id); if (list) list.push(place); else places.set(id, [place]); } };
  for (const table of [...inTables.keys()].sort()) {
    for (const f of inTables.get(table)!) {
      // A card's project is its board's; its history is labelled with the card.
      if (f.card !== undefined) {
        const c = cardInfo.get(f.card);
        if (table === "card_moves") f.place.label = c ? `${c.label} — history` : "a removed card's history";
        f.place.projectId = c ? boardProject.get(laneBoard.get(c.lane) ?? "") ?? null : null;
      }
      add(f);
    }
  }
  textFiles.forEach((f, i) => add({ ids: inDrive[i], place: f.place }));
  binnedTexts.forEach((f, i) => add({ ids: inBin[i], place: f.place }));
  stored.forEach((d, i) => add({ ids: inStored[i], place: d.place() }));
  /*
    >>> RESTRICTION: a request belongs to the person who writes it. Everybody here may know that it shows the file.
    Its words stay out of the answer, and so does its id, which is made from the person's.
  */
  for (const { ids, projectId } of inRequests) {
    const name = projectId && projectName.get(projectId);
    add({ ids, place: { type: "setting", id: "request", label: `Unsent request${name ? ` — ${short(name)}` : ""}`, projectId: name ? projectId : null } });
  }
  inSessions.forEach(add);
  return { places, titles };
}

/**
 * The attachment ids a session's turns show: the list its row keeps, or — for a session synced
 * before that list existed, or one with too many images for it — its turns, page by page. What
 * the turns gave is then kept on the row, so they are read once.
 */
async function sessionImages(docs: DocStore, s: DocRow<SessionDoc>): Promise<string[]> {
  const indexed = typeof s.attachmentIdsAt === "number" && Array.isArray(s.attachmentIds);
  const from = indexed ? (s.attachmentIdsAt as number) : 0;
  const ids = new Set<string>(indexed ? s.attachmentIds : []);
  if (from >= (s.turnCount ?? 0) || !SESSION_ID.test(s.id)) return [...ids];
  let after = from - 1;
  let upTo = from;
  for (;;) {
    const turns = await docs.query<{ seq: number; attachments?: string[] }>(claudeTurns(s.id), { where: [["seq", ">", after]], orderBy: ["seq", "asc"], limit: TURN_PAGE });
    for (const t of turns) {
      upTo = Math.max(upTo, t.seq + 1);
      for (const url of t.attachments ?? []) {
        const id = url.slice(url.lastIndexOf("/") + 1);
        if (ATTACHMENT_ID.test(id)) ids.add(id);
      }
    }
    if (turns.length < TURN_PAGE) break;
    after = turns[turns.length - 1].seq;
  }
  const all = [...ids];
  if (upTo === s.turnCount && all.length <= MAX_INDEXED_ATTACHMENTS) {
    // Bookkeeping only: if a sync rewrites the row meanwhile it simply drops this, and the turns are read again next time.
    await docs.patch(CLAUDE_SESSIONS, s.id, { attachmentIds: all, attachmentIdsAt: upTo }).catch(() => false);
  }
  return all;
}

/* ── the list ─────────────────────────────────────────────────────────────────────────── */

/** A project id, "_none" (filed under no project), or nothing for everything: as a request names it. */
const asProject = (v: string | null | undefined): string | null | undefined => (v === "_none" ? null : v || undefined);

/** Bounded, so a huge Drive cannot stall the page. */
const DRIVE_MAX = 5000;

/**
 * The files a view of `project` can show, newest first, and the projects of the workspace. `reader`: who sees the list (whoDidIt.ts).
 * >>> RULE: nothing here looks up where a file is used. The names must not wait for that (#card1368).
 */
async function listed(reader: Principal | null, project: string | null | undefined, kind?: FileKind | null) {
  const store = await getStore();
  const want = (k: FileKind) => !kind || kind === k;
  const [projects, pasted, unfiled, assets, drive] = await Promise.all([
    store.listProjects(),
    want("attachment") ? listAttachments(project) : [],
    // A paste that is filed nowhere may turn out to belong to this project (`inferProject`).
    want("attachment") && project ? listAttachments(null) : [],
    want("asset") && project !== null ? (project ? store.listAssets(project) : store.listAllAssets()) : [],
    want("drive") && project === undefined ? store.listDriveFiles(DRIVE_MAX).then((nodes) => withAdders(reader, nodes)) : [],
  ]);
  const known = new Set(projects.map((p) => p.id));
  // By id: a file that is given a project between the two queries is in both.
  const attachments = new Map([...pasted, ...unfiled].map((a) => [a.id, a]));
  const files: ListedFile[] = [
    ...[...attachments.values()].map((a): ListedFile => ({
      id: a.id, kind: "attachment", name: a.name, contentType: a.contentType, size: a.size, projectId: a.projectId, noProject: a.noProject || undefined,
      // A record can lack its time (lib/attachments.ts). It stands last then: the sorting below broke the page for everybody.
      url: attachmentUrl(a.id), source: a.source, uploadedBy: a.uploadedBy, createdAt: typeof a.createdAt === "string" ? a.createdAt : "", sessionId: a.sessionId,
    })),
    // The time is in the address: the browser keeps a file for some minutes, and opened the older one after a new version (#card1581).
    ...assets.filter((a) => known.has(a.projectId)).map((a): ListedFile => ({
      id: a.id, kind: "asset", name: a.name, contentType: a.contentType, size: a.size, projectId: a.projectId,
      url: `/api/assets/${a.id}?v=${encodeURIComponent(a.updatedAt)}`, source: a.folder || "assets", uploadedBy: null, createdAt: a.createdAt, sessionId: null,
    })),
    ...drive.map((n): ListedFile => ({
      id: n.id, kind: "drive", name: n.name, contentType: n.contentType ?? "application/octet-stream", size: n.size, projectId: null,
      url: `/api/drive/${n.id}/raw?v=${encodeURIComponent(n.updatedAt)}`, source: "drive", uploadedBy: n.person === undefined ? n.addedBy : n.person, createdAt: n.createdAt, sessionId: null,
    })),
  ];
  return { files: files.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), projects };
}

/** The list without where each file is used: all of it, for the page to narrow down. */
export async function listFileInfo(project?: string | null, reader: Principal | null = null): Promise<FileInfoList> {
  const [{ files, projects }, settings] = await Promise.all([listed(reader, asProject(project)), getFileSettings()]);
  return { files, projects: projects.map(({ id, name, brandColor }) => ({ id, name, brandColor })), retentionDays: settings.attachmentRetentionDays };
}

/**
 * File each paste that was made before the editor knew its project where its content lives.
 * >>> RULE: never over a person's choice (#card1368). The page shows the file while the search runs, so look at it again
 * first. And finish before the answer goes out: what is left behind stands still on Cloud Run until the next request,
 * which may be the one that moves this file.
 */
async function fileUnfiled(ids: readonly string[], places: Places): Promise<void> {
  const file = async (id: string) => {
    const projectId = inferProject(places.get(id) ?? []);
    if (!projectId) return;
    const a = await getAttachment(id);
    if (a && !a.projectId && !a.noProject) await setAttachmentProject(id, projectId);
  };
  await Promise.all(ids.map((id) => file(id).catch(() => {})));
}

/**
 * Where every file is used, for a page that has the list. Throws `UsageUnknown` like `usageIndex`.
 * `pasted` false: the list holds no pasted file, so there is nothing to look up.
 */
export async function filePlaces(pasted: boolean): Promise<FilePlaces> {
  const records = reconcileAttachments().catch(() => ({ added: 0, unfiled: [] }));
  const { places, titles } = pasted ? await usageIndex() : NO_USAGE;
  const { added, unfiled } = await records;
  await fileUnfiled(unfiled, places);
  const sessions = new Set([...places.values()].flat().filter((u) => u.type === "session").map((u) => u.id));
  return { places: Object.fromEntries(places), titles: Object.fromEntries([...sessions].map((id) => [id, titles.get(id) ?? null])), added };
}

export interface FileQuery extends Omit<FileFilter, "project"> {
  /** a project id, "_none" (filed under no project), or undefined for everything */
  project?: string | null;
  limit?: number;
}

export interface FileList {
  files: FileRow[];
  totals: { count: number; bytes: number; unused: number; unusedBytes: number };
  retentionDays: number;
}

/**
 * The whole answer at once, narrowed down by the server: for Claude (`phd_list_files`), scripts, and a
 * page that was opened before the list came in two answers.
 */
export async function listFiles(query: FileQuery = {}, reader: Principal | null = null): Promise<FileList> {
  await reconcileAttachments().catch(() => null);
  const project = asProject(query.project);
  const { files: found, projects } = await listed(reader, project, query.kind);
  const pasted = found.filter((f) => f.kind === "attachment");
  const { places, titles } = pasted.length ? await usageIndex() : NO_USAGE;
  await fileUnfiled(pasted.filter((f) => !f.projectId).map((f) => f.id), places);
  const rows = withPlaces(found, (f) => places.get(f.id) ?? [], new Map(projects.map((p) => [p.id, p.name])), titles);
  const files = filterFiles(rows, { ...query, project });
  const all = sumOf(files), unused = sumOf(files.filter(isUnused));
  return {
    files: files.slice(0, Math.min(Math.max(query.limit ?? 500, 1), 2000)),
    totals: { ...all, unused: unused.count, unusedBytes: unused.bytes },
    retentionDays: (await getFileSettings()).attachmentRetentionDays,
  };
}

/* ── deleting ─────────────────────────────────────────────────────────────────────────── */

export interface DeleteResult { deleted: number; skipped: { kind: FileKind; id: string; reason: string }[] }

/**
 * Delete the listed files.
 * >>> An attachment that saved content still shows is SKIPPED (with the reason) unless `force`:
 * deleting it would leave a broken image in a card or a note, and the person should decide that
 * knowingly, not find out later.
 */
export async function deleteFiles(ids: unknown, force: boolean, who?: DoneBy): Promise<DeleteResult> {
  const list = (Array.isArray(ids) ? ids : []) as { kind?: unknown; id?: unknown }[];
  const store = await getStore();
  const out: DeleteResult = { deleted: 0, skipped: [] };
  // >>> Which named attachments exist is asked FIRST: the scan reads the whole workspace, and a
  // request naming only files that are not there must not be able to make it run (again and again).
  const present = new Set<string>();
  for (const x of list) {
    const id = typeof x?.id === "string" ? x.id : "";
    if (x?.kind === "attachment" && ATTACHMENT_ID.test(id) && !present.has(id) && (await getAttachment(id))) present.add(id);
  }
  // >>> A scan is needed only to say "unused" — that is what deletes. When the remembered
  // answer already shows every named file in use, they are skipped on its strength: a stale "in
  // use" deletes nothing, and naming a used file (GET /api/files lists them all) must not buy a
  // whole-workspace scan per request.
  const kept = present.size && !force ? rememberedUsage() : null;
  const allShown = kept !== null && [...present].every((id) => (kept.get(id)?.length ?? 0) > 0);
  const usage = present.size && !force ? (allShown ? kept : (await usageIndex()).places) : null;
  for (const x of list) {
    const id = typeof x?.id === "string" ? x.id : "";
    const kind = x?.kind as FileKind;
    if (!id || (kind !== "attachment" && kind !== "asset" && kind !== "drive")) continue;
    try {
      if (kind === "attachment") {
        if (!ATTACHMENT_ID.test(id)) { out.skipped.push({ kind, id, reason: "not a file" }); continue; }
        if (!present.has(id)) { out.skipped.push({ kind, id, reason: "already gone" }); continue; }
        const used = usage?.get(id) ?? [];
        if (used.length) { out.skipped.push({ kind, id, reason: `still shown in ${used.length === 1 ? used[0].label : `${used.length} places`}` }); continue; }
        await deleteAttachment(id);
      } else if (kind === "asset") {
        if (!(await store.getAsset(id))) { out.skipped.push({ kind, id, reason: "already gone" }); continue; }
        await store.deleteAsset(id, who);
      } else {
        const node = await store.getDriveNode(id);
        if (!node || node.kind !== "file") { out.skipped.push({ kind, id, reason: "already gone" }); continue; }
        await store.deleteDriveNode(id, who);
      }
      out.deleted++;
    } catch (e) {
      out.skipped.push({ kind, id, reason: (e as Error).message.slice(0, 120) });
    }
  }
  if (out.deleted) forgetUsage();
  return out;
}

/**
 * Is a Claude Code session still stored — or being stored right now? A first upload claims its
 * piece (claudeParts) before it files the session's images, and writes the session row last.
 */
async function sessionKept(docs: DocStore, sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false;
  if (await docs.get(CLAUDE_SESSIONS, sessionId)) return true;
  return (await docs.query(claudeParts(sessionId), { limit: 1 })).length > 0;
}

/**
 * Remove attachments that nothing shows and that are older than the cut-off.
 * `olderThanDays` 0 = every unused one, whatever its age (a person pressing "Delete unused").
 * >>> Throws `UsageUnknown`, having deleted nothing, when the workspace could not be read in full.
 * >>> RESTRICTION: the daily clean-up deletes nothing in a workspace without a project. That is what the wrong database looks
 * like, and there every picture in the bucket is unused. The skill files have the same guard (`sweepSkillBytes`, #card1998).
 */
export async function cleanAttachments(opts: { projectId?: string | null; olderThanDays: number }): Promise<{ deleted: number; bytes: number }> {
  const cutoff = new Date(Date.now() - Math.max(0, opts.olderThanDays) * 86_400_000).toISOString();
  // A file without a time is not known to be old: only the button takes it, whose dialog counted it.
  const old = (a: Attachment) => a.createdAt <= cutoff && !((a.foundAt ?? "") > cutoff);
  const candidates = (await listAttachments()).filter((a) => (opts.projectId === undefined || a.projectId === opts.projectId) && (opts.olderThanDays <= 0 || old(a)));
  // Nothing old enough to remove — no need to read the whole workspace to find that out.
  if (!candidates.length) return { deleted: 0, bytes: 0 };
  if (opts.olderThanDays > 0 && !(await (await getStore()).listProjects()).length) return { deleted: 0, bytes: 0 };
  const { places } = await usageIndex();
  const docs = await getDocStore();
  let deleted = 0, bytes = 0;
  for (const a of candidates) {
    if ((places.get(a.id)?.length ?? 0) > 0) continue;
    // Its createdAt is the transcript's own time, so a session uploaded today can bring "old"
    // images — and the scan may have run just before its row was written.
    if (a.sessionId && (await sessionKept(docs, a.sessionId))) continue;
    await deleteAttachment(a.id);
    deleted++;
    bytes += a.size;
  }
  if (deleted) forgetUsage();
  return { deleted, bytes };
}

/* ── housekeeping ─────────────────────────────────────────────────────────────────────── */

/**
 * Why a part of a run did not get through. The next run tries again. What the part removed before it broke off may be missing in its numbers.
 * `since`: the last run in which it worked, or the first run when it never did. Absent on a report saved before #card1921.
 */
interface PartFault { error?: string; since?: string }

/** What one run did. `attachments.error` is also the answer when nothing was deleted because the workspace could not be read in full. */
export interface HousekeepingReport {
  attachments: { deleted: number; bytes: number } & PartFault;
  bin: { purged: number; objects: number } & PartFault;
  /** The skills library's half (lib/skills/gc.ts). Absent on a report saved before it existed. */
  skills?: SkillsSweepReport & PartFault;
  at: string;
  /** The scheduler started this run, so it comes again a day later. Absent: a visit to Files did (`housekeepingIfDue`). */
  by?: "scheduler";
}

/** The part that has not worked for longest, or null when every part of the run worked. */
export function housekeepingFault(r: HousekeepingReport): { error: string; since: string } | null {
  const faults = [r.attachments, r.bin, r.skills].flatMap((p) => (p?.error ? [{ error: p.error, since: p.since ?? r.at }] : []));
  return faults.sort((a, b) => compareStrings(a.since, b.since))[0] ?? null;
}

/** What the last run wrote down. Null before the first one. Pages show it, so an error in it names no folder of the server (`faultLine`). */
export async function lastHousekeeping(): Promise<HousekeepingReport | null> {
  const last = await (await getDocStore()).get<HousekeepingReport>(SETTINGS, "housekeeping");
  for (const p of [last?.attachments, last?.bin, last?.skills]) if (p?.error) p.error = faultLine(p.error);
  return last;
}

/**
 * The daily tidy-up: unused attachments past their retention, and bin entries past theirs
 * (with the bytes they were holding). Each retention set to 0 switches its half off.
 * >>> RULE: a part that fails says so in the report, and the others go on. Settings → Cloud reads the report (`cleanupCheck`):
 * a run that threw and left none looked like a scheduler that does not call, which has another way out (#card1921).
 */
export async function runHousekeeping(by?: HousekeepingReport["by"]): Promise<HousekeepingReport> {
  const settings = await getFileSettings();
  await reconcileAttachments(true).catch(() => null);
  const part = async <T extends object>(nothing: T, run: () => Promise<T>): Promise<T & { error?: string }> => {
    try { return await run(); }
    catch (e) {
      // Never an empty text: that would count as a part that worked.
      const error = (e as Error | null)?.message || String(e);
      console.error("[housekeeping]", error);
      return { ...nothing, error };
    }
  };
  const none = { deleted: 0, bytes: 0 }, days = settings.attachmentRetentionDays;
  const attachments = await part(none, async () => (days > 0 ? cleanAttachments({ olderThanDays: days }) : none));
  const bin = await part({ purged: 0, objects: 0 }, () => cleanBin(settings.binRetentionDays));
  // Expired holds on Claude Code session ids (lib/claude/sync.ts) — they are checked on read; this only keeps the collection small.
  await sweepClaims().catch((e) => console.error("[housekeeping]", (e as Error).message));
  // The skills library: upload sessions nobody finished, and skills deleted longer ago than they can be restored.
  // `sweepSkills` never throws — a failure is in its `error`, and the halves above have already run.
  const skills = await sweepSkills();
  const report: HousekeepingReport = { attachments, bin, skills, at: new Date().toISOString(), ...(by && { by }) };
  if (housekeepingFault(report)) {
    // Each part on its own: two parts that fail for one night each are no part that has not worked for two nights.
    const last = await lastHousekeeping().catch(() => null);
    for (const p of ["attachments", "bin", "skills"] as const) {
      if (report[p]?.error) report[p].since = (last?.[p]?.error ? last[p].since : undefined) ?? last?.at ?? report.at;
    }
  }
  await (await getDocStore()).set(SETTINGS, "housekeeping", { ...report }).catch(() => {});
  return report;
}

const HOUR = 3600_000, DAY = 24 * HOUR;

/**
 * Has this version of the app been at this database for less than a day? The first visit that would start the clean-up only
 * writes down that the version was here.
 * >>> WHY, beside the note that a deploy leaves (`noteScheduled`): the script leaves it with its last call, when the new version already
 * answers, and only when it could set up the daily job. Whoever opened Files before that, or where the job is paused or forbidden,
 * started the clean-up on a database that was named by mistake. Cloud Run gives each deploy a name of its own, so the app
 * sees that without being told. Other servers have no such name.
 * >>> WHY a document for each version, and not one for all: two versions that share the traffic would take turns at being the
 * new one, and nothing would ever be cleaned up. It ends after three months (TTL), and then the version waits one more day.
 */
async function newHere(docs: DocStore, now: number): Promise<boolean> {
  const version = dashboardRevision();
  if (!version) return false;
  const id = `housekeeping-version-${version}`, seen = await docs.get<{ at: string }>(RATE_LIMITS, id);
  if (!seen) await docs.set(RATE_LIMITS, id, { at: new Date(now).toISOString(), expireAt: new Date(now + 90 * DAY).toISOString() });
  return !seen || now - Date.parse(seen.at) < DAY;
}

/**
 * Run housekeeping at most once a day WITHOUT a scheduler — called from a request, never awaited.
 * >>> WHY both this and the cron route: Cloud Scheduler is the reliable path the deploy sets up;
 * this covers a local install, an emulator, or a deployment whose scheduler was never created.
 * Where the scheduler comes each night, a visit starts nothing: one run reads the whole workspace.
 * >>> RULE: never within a day after a backup was loaded (`restored`, lib/backup/target.ts, and `housekeeping-scheduled`, which the
 * restore of the Mac kit writes) or a deploy was made (`newHere`, and `noteScheduled` in lib/cloudStatus.ts). People open Files
 * exactly then, to see whether everything came along, and what is past its days in the Bin or unknown to a wrong database is
 * deleted for good (#card2088).
 * The `create` of a per-day marker makes it once per day across every instance.
 */
export function housekeepingIfDue(): void {
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const mem = globalThis as unknown as { __phdHousekeptDay?: string };
  if (mem.__phdHousekeptDay === day) return;
  mem.__phdHousekeptDay = day;
  void (async () => {
    try {
      const docs = await getDocStore();
      const [last, ...holds] = await Promise.all(["housekeeping", "restored", "housekeeping-scheduled"].map((name) => docs.get<{ at?: string; by?: string }>(SETTINGS, name)));
      const within = (doc: { at?: string } | null, hours: number) => now - Date.parse(doc?.at ?? "") < hours * HOUR;   // never: NaN, and that is false
      // The scheduler's next run is due a day after its last one. A visit in the hours before would be a second run on that day.
      // Without a scheduler it is less than a day: somebody who comes at nine each day comes a few minutes early on every other day.
      if (within(last, last?.by === "scheduler" ? 26 : 20) || holds.some((doc) => within(doc, 24)) || (await newHere(docs, now))) { delete mem.__phdHousekeptDay; return; }   // a later visit today may be the one
      const won = await docs.create(RATE_LIMITS, `housekeeping-${day}`, { at: new Date().toISOString(), expireAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
      if (won) await runHousekeeping();
    } catch (e) {
      console.error("[housekeeping]", (e as Error).message);
    }
  })();
}
