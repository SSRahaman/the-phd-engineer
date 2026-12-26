import "server-only";
import { getDocStore, getObjectStore, getStore } from "./store";
import { CLAUDE_SESSIONS, RATE_LIMITS, SETTINGS, claudeParts, claudeTurns } from "./store/collections";
import type { DocRow, DocStore } from "./store/docs";
import type { Row } from "./store/rows";
import { subscribe } from "./live";
import {
  ATTACHMENT_ID, attachmentUrl, deleteAttachment, getAttachment, getFileSettings, listAttachments, reconcileAttachments, setAttachmentProject,
} from "./attachments";
import { MAX_INDEXED_ATTACHMENTS, SESSION_ID, sweepClaims, type SessionDoc } from "./claude/sync";
import { forgetPurgedProjects } from "./deviceData";
import { eachLimit } from "./skills/pool";
import { sweepSkills, type SkillsSweepReport } from "./skills/gc";
import type { DataStore, DriveNode, Project } from "./store/types";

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
 * object store, and the turns of every Claude Code session still stored. Assets and Drive files
 * are things a person placed deliberately — they are not judged "unused" and are never auto-removed.
 * >>> Deleting is asymmetric on purpose: an asset or Drive file goes to the BIN (restorable);
 * an attachment is deleted for good — it is a copy of something that was pasted, and the content
 * that shows it is the thing worth keeping.
 */

export type FileKind = "attachment" | "asset" | "drive";

export interface UsedIn {
  /**
   * What kind of place. The first six are a project's content, and the Files page puts its word for
   * the kind before `label` (components/files/FilesList.tsx, `USED_AS`). The others name themselves
   * in `label` ("Drive: notes.md") — most are outside any project, where "Doc" would be wrong:
   * roadmap = a roadmap item · drive = a Drive text file · product = a product (resource) doc ·
   * setting = a workspace setting (a project group, a shortcut) · session = a Claude Code session ·
   * bin = something in the bin.
   */
  type: "card" | "note" | "doc" | "memory" | "sop" | "log" | "roadmap" | "drive" | "product" | "setting" | "session" | "bin";
  id: string;
  label: string;
  /** null = shown outside any project (the Drive, a product doc, a setting, a session filed under no project) */
  projectId: string | null;
}

export interface FileRow {
  id: string;
  kind: FileKind;
  name: string;
  contentType: string;
  size: number;
  projectId: string | null;
  projectName: string | null;
  url: string;
  /** attachment: paste | drop | pick | api | claude · asset: the folder · drive: "drive" */
  source: string;
  uploadedBy: string | null;
  createdAt: string;
  usedIn: UsedIn[];
  /** attachment from a Claude Code session: which one */
  sessionId: string | null;
  sessionTitle: string | null;
}

/* ── where is each attachment shown? ──────────────────────────────────────────────────── */

const UPLOAD_REF = /\/api\/uploads\/([A-Za-z0-9_-]{6,80}\.(?:png|jpe?g|gif|webp|svg))/g;

const short = (s: string | null | undefined, n = 60): string => {
  const t = (s ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t || "(untitled)";
};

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
       (resource) docs, and every text file in the Drive;
    3. Claude Code sessions: the images each one's turns show (see `attachmentIds` in claude/sync.ts).

  WHAT IT COSTS (Firestore): one document read per row — tables and sessions are walked by
  document id (`rawReadAfter`, `afterId`), each page starting after the last id of the one before,
  so nothing is read twice and no skipped row is billed. Plus one object read per template,
  feature-notes file, product doc and Drive text file — at most the first MAX_TEXT_BYTES of each —,
  one read per Claude session (and its turns once, for a session synced before its image list was
  kept). Several are read side by side (`READS_AT_ONCE`, `TEXTS_AT_ONCE`), and no more than that is
  in memory at a time. It runs once a day (housekeeping, and only when some file is old enough to be
  removed), before a delete of a file that exists (not when the remembered answer already shows every
  named file in use), and each time someone opens Files.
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

/** Where a row of `table` is shown, in the words of the Files page. Cards are resolved to their project after the scan. */
function placeOf(table: string, r: Row): UsedIn {
  const id = text(r.id);
  const projectId = text(r.project_id) || null;
  switch (table) {
    case "projects": return { type: "doc", id, label: `${short(text(r.name))} — overview`, projectId: id };
    case "project_notes": return { type: "note", id, label: short(text(r.title)), projectId };
    case "project_docs": return { type: "doc", id, label: short(text(r.title)), projectId };
    case "project_memory": return { type: "memory", id, label: `${short(text(r.content))}${r.deleted_at ? " (removed)" : ""}`, projectId };
    case "project_sop": return { type: "sop", id, label: `SOP ${Number(r.position) + 1}: ${short(text(r.text), 40)}`, projectId };
    case "project_log": return { type: "log", id, label: short(text(r.action)), projectId };
    case "project_roadmap": return { type: "roadmap", id, label: `Roadmap: ${short(text(r.title))}`, projectId };
    case "project_cheatsheets": return { type: "doc", id, label: `Cheatsheet: ${short(text(r.library))}`, projectId };
    case "app_connections": return { type: "doc", id, label: `Connection note: ${short(text(r.note), 40)}`, projectId };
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
  const textFiles: Array<{ key: string; what: string; place: UsedIn }> = [];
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
      else if (table === "drive_nodes" && r.kind === "file" && typeof r.object_key === "string" && isTextFile(text(r.content_type), text(r.name))) {
        textFiles.push({ key: r.object_key, what: `the Drive file "${text(r.name)}"`, place: { type: "drive", id, label: `Drive: ${short(text(r.name))}`, projectId: null } });
      }
      const ids = shownIn(Object.values(r));
      if (ids.length) found.push({ ids, place: placeOf(table, r), card: table === "cards" ? id : table === "card_moves" ? text(r.card_id) : undefined });
    }
  });

  /* 2. documents in the object store — at most the first MAX_TEXT_BYTES of each */
  const objects = getObjectStore();
  /** What each of these texts shows, in their order. */
  const readTexts = async (texts: ReadonlyArray<{ key: string; what: string }>): Promise<string[][]> => {
    const found: string[][] = texts.map(() => []);
    await eachLimit([...texts.keys()], TEXTS_AT_ONCE, async (i) => {
      if (stopped) return;
      // >>> Always a bounded read, whatever size the listing says: a Drive file's recorded size is
      // written before its bytes, so two uploads under one name can leave a small size beside a large object.
      const buf = await step(texts[i].what, () => objects.getHead(texts[i].key, MAX_TEXT_BYTES));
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
    for (let after = ""; !stopped; ) {
      const page = await docs.query<SessionDoc>(CLAUDE_SESSIONS, { afterId: after, limit: SESSION_PAGE });
      for (const s of page) {
        titles.set(s.id, s.title ?? null);
        inSessions.push({ ids: await sessionImages(docs, s), place: { type: "session", id: s.id, label: `Claude Code session: ${short(s.title)}`, projectId: s.projectId ?? null } });
      }
      if (page.length < SESSION_PAGE) return;
      after = page[page.length - 1].id;
    }
  });

  const tables = (await step("the list of tables", () => whole.rawTables())).filter((t) => t !== "trash" && !NOT_CONTENT.has(t));
  await eachLimit([readSessions, readStored, ...tables.map((t) => () => readTable(t))], READS_AT_ONCE, (read) => read());
  /*
    >>> RULE: the bin is read when every other table has been. A row that is deleted while the scan runs
    moves into it. Read side by side, that row could be missing from both, and its pictures would count
    as unused. For the same reason the bin is read even when it was empty at the start.
  */
  await eachLimit([() => readTable("trash"), async () => { inDrive = await readTexts(textFiles); }], 2, (read) => read());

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
  stored.forEach((d, i) => add({ ids: inStored[i], place: d.place() }));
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

export interface FileQuery {
  /** a project id, "_none" (filed under no project), or undefined for everything */
  project?: string | null;
  kind?: FileKind | null;
  q?: string | null;
  /** only attachments that nothing shows */
  unused?: boolean;
  limit?: number;
}

export interface FileList {
  files: FileRow[];
  totals: { count: number; bytes: number; unused: number; unusedBytes: number };
  retentionDays: number;
}

async function driveFiles(): Promise<DriveNode[]> {
  // The Drive is a tree; walk it breadth-first. Bounded, so a huge Drive cannot stall the page.
  const store = await getStore();
  const out: DriveNode[] = [];
  const queue: (string | null)[] = [null];
  let folders = 0;
  while (queue.length && folders < 400 && out.length < 5000) {
    const parent = queue.shift() as string | null;
    folders++;
    for (const n of await store.listDrive(parent)) {
      if (n.kind === "folder") queue.push(n.id); else out.push(n);
    }
  }
  return out;
}

export async function listFiles(query: FileQuery = {}): Promise<FileList> {
  await reconcileAttachments().catch(() => 0);
  const store = await getStore();
  const projects = await store.listProjects();
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  const wantProject = query.project === "_none" ? null : query.project || undefined;
  const rows: FileRow[] = [];

  if (!query.kind || query.kind === "attachment") {
    const attachments = await listAttachments();
    const usage = await usageIndex();
    const sessionIds = [...new Set(attachments.map((a) => a.sessionId).filter((s): s is string => Boolean(s)))].slice(0, 200);
    const docs = await getDocStore();
    const titles = new Map<string, string | null>();
    await Promise.all(sessionIds.map(async (id) => { titles.set(id, (await docs.get<{ title?: string | null }>(CLAUDE_SESSIONS, id).catch(() => null))?.title ?? null); }));
    for (const a of attachments) {
      const usedIn = usage.places.get(a.id) ?? [];
      // A paste made before the editor knew its project is filed where its content lives.
      const projectId = a.projectId ?? inferProject(usedIn);
      if (!a.projectId && projectId) void setAttachmentProject(a.id, projectId).catch(() => {});
      rows.push({
        id: a.id, kind: "attachment", name: a.name, contentType: a.contentType, size: a.size, projectId, projectName: projectId ? nameOf.get(projectId) ?? null : null,
        url: attachmentUrl(a.id), source: a.source, uploadedBy: a.uploadedBy, createdAt: a.createdAt, usedIn,
        sessionId: a.sessionId, sessionTitle: a.sessionId ? titles.get(a.sessionId) ?? null : null,
      });
    }
  }
  if (!query.kind || query.kind === "asset") {
    const wanted: Project[] = wantProject ? projects.filter((p) => p.id === wantProject) : wantProject === null ? [] : projects;
    for (const p of wanted) {
      for (const a of await store.listAssets(p.id).catch(() => [])) {
        rows.push({
          id: a.id, kind: "asset", name: a.name, contentType: a.contentType, size: a.size, projectId: p.id, projectName: p.name,
          url: `/api/assets/${a.id}`, source: a.folder || "assets", uploadedBy: null, createdAt: a.createdAt, usedIn: [], sessionId: null, sessionTitle: null,
        });
      }
    }
  }
  if ((!query.kind || query.kind === "drive") && wantProject === undefined) {
    for (const n of await driveFiles()) {
      rows.push({
        id: n.id, kind: "drive", name: n.name, contentType: n.contentType ?? "application/octet-stream", size: n.size, projectId: null, projectName: null,
        url: `/api/drive/${n.id}/raw`, source: "drive", uploadedBy: n.addedBy, createdAt: n.createdAt, usedIn: [], sessionId: null, sessionTitle: null,
      });
    }
  }

  const needle = (query.q ?? "").trim().toLowerCase();
  const isUnused = (f: FileRow) => f.kind === "attachment" && f.usedIn.length === 0;
  let files = rows.filter((f) => {
    if (wantProject !== undefined && f.kind !== "drive" && f.projectId !== wantProject) return false;
    if (needle && ![f.name, f.projectName, f.sessionTitle, f.source].some((v) => v?.toLowerCase().includes(needle))) return false;
    if (query.unused && !isUnused(f)) return false;
    return true;
  });
  files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const totals = {
    count: files.length,
    bytes: files.reduce((n, f) => n + f.size, 0),
    unused: files.filter(isUnused).length,
    unusedBytes: files.filter(isUnused).reduce((n, f) => n + f.size, 0),
  };
  files = files.slice(0, Math.min(Math.max(query.limit ?? 500, 1), 2000));
  return { files, totals, retentionDays: (await getFileSettings()).attachmentRetentionDays };
}

function inferProject(usedIn: UsedIn[]): string | null {
  const ids = [...new Set(usedIn.map((u) => u.projectId).filter((p): p is string => Boolean(p)))];
  return ids.length === 1 ? ids[0] : null;
}

/* ── deleting ─────────────────────────────────────────────────────────────────────────── */

export interface DeleteResult { deleted: number; skipped: { kind: FileKind; id: string; reason: string }[] }

/**
 * Delete the listed files.
 * >>> An attachment that saved content still shows is SKIPPED (with the reason) unless `force`:
 * deleting it would leave a broken image in a card or a note, and the person should decide that
 * knowingly, not find out later.
 */
export async function deleteFiles(ids: unknown, force: boolean): Promise<DeleteResult> {
  const list = (Array.isArray(ids) ? ids : []).slice(0, 1000) as { kind?: unknown; id?: unknown }[];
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
        await store.deleteAsset(id);
      } else {
        const node = await store.getDriveNode(id);
        if (!node || node.kind !== "file") { out.skipped.push({ kind, id, reason: "already gone" }); continue; }
        await store.deleteDriveNode(id);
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
 */
export async function cleanAttachments(opts: { projectId?: string | null; olderThanDays: number }): Promise<{ deleted: number; bytes: number }> {
  const cutoff = new Date(Date.now() - Math.max(0, opts.olderThanDays) * 86_400_000).toISOString();
  const candidates = (await listAttachments()).filter((a) => (opts.projectId === undefined || a.projectId === opts.projectId) && a.createdAt <= cutoff);
  // Nothing old enough to remove — no need to read the whole workspace to find that out.
  if (!candidates.length) return { deleted: 0, bytes: 0 };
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

/** `attachments.error` — the clean-up was skipped (nothing deleted) because the workspace could not be read in full. */
export interface HousekeepingReport {
  attachments: { deleted: number; bytes: number; error?: string };
  bin: { purged: number; objects: number };
  /** The skills library's half (lib/skills/gc.ts). Absent on a report saved before it existed. */
  skills?: SkillsSweepReport;
  at: string;
}

/**
 * The daily tidy-up: unused attachments past their retention, and bin entries past theirs
 * (with the bytes they were holding). Each retention set to 0 switches its half off.
 */
export async function runHousekeeping(): Promise<HousekeepingReport> {
  const settings = await getFileSettings();
  await reconcileAttachments(true).catch(() => 0);
  let attachments: HousekeepingReport["attachments"] = { deleted: 0, bytes: 0 };
  if (settings.attachmentRetentionDays > 0) {
    try {
      attachments = await cleanAttachments({ olderThanDays: settings.attachmentRetentionDays });
    } catch (e) {
      if (!(e instanceof UsageUnknown)) throw e;
      console.error("[housekeeping]", e.message);
      attachments = { deleted: 0, bytes: 0, error: e.message };
    }
  }

  const bin = { purged: 0, objects: 0 };
  if (settings.binRetentionDays > 0) {
    const store = await getStore();
    const cutoff = new Date(Date.now() - settings.binRetentionDays * 86_400_000).toISOString();
    const objects = getObjectStore();
    for (const entry of await store.listTrash(2000)) {
      if (entry.deletedAt > cutoff) continue;
      const keys = await store.purgeTrash(entry.id).catch(() => null);
      if (!keys) continue;   // still in the bin; the next run tries again
      await forgetPurgedProjects([entry]);
      for (const k of keys) await objects.delete(k).catch(() => {});
      bin.purged++;
      bin.objects += keys.length;
    }
  }
  // Expired holds on Claude Code session ids (lib/claude/sync.ts) — they are checked on read; this only keeps the collection small.
  await sweepClaims().catch((e) => console.error("[housekeeping]", (e as Error).message));
  // The skills library: upload sessions nobody finished, and skills deleted longer ago than they can be restored.
  // `sweepSkills` never throws — a failure is in its `error`, and the halves above have already run.
  const skills = await sweepSkills();
  const report: HousekeepingReport = { attachments, bin, skills, at: new Date().toISOString() };
  await (await getDocStore()).set(SETTINGS, "housekeeping", { ...report }).catch(() => {});
  return report;
}

/**
 * Run housekeeping at most once a day WITHOUT a scheduler — called from a request, never awaited.
 * >>> WHY both this and the cron route: Cloud Scheduler is the reliable path the deploy sets up;
 * this covers a local install, an emulator, or a deployment whose scheduler was never created.
 * The `create` of a per-day marker makes it once per day across every instance.
 */
export function housekeepingIfDue(): void {
  const day = new Date().toISOString().slice(0, 10);
  const mem = globalThis as unknown as { __phdHousekeptDay?: string };
  if (mem.__phdHousekeptDay === day) return;
  mem.__phdHousekeptDay = day;
  void (async () => {
    try {
      const docs = await getDocStore();
      const won = await docs.create(RATE_LIMITS, `housekeeping-${day}`, { at: new Date().toISOString(), expireAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
      if (won) await runHousekeeping();
    } catch (e) {
      console.error("[housekeeping]", (e as Error).message);
    }
  })();
}
