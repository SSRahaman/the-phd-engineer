import "server-only";
import { getDocStore, getObjectStore, getStore } from "./store";
import { CLAUDE_SESSIONS, RATE_LIMITS, SETTINGS, claudeParts, claudeTurns } from "./store/collections";
import type { DocRow, DocStore } from "./store/docs";
import type { Row } from "./store/rows";
import { subscribe } from "./live";
import {
  ATTACHMENT_ID, attachmentUrl, deleteAttachment, getFileSettings, listAttachments, reconcileAttachments, setAttachmentProject,
} from "./attachments";
import { MAX_INDEXED_ATTACHMENTS, SESSION_ID, type SessionDoc } from "./claude/sync";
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
  type: "card" | "note" | "doc" | "memory" | "sop" | "log";
  id: string;
  label: string;
  /** null = shown outside any project (the Drive, a product doc, a shortcut) */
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

interface Usage { at: number; map: Map<string, UsedIn[]> }
const g = globalThis as unknown as { __phdFileUsage?: Usage; __phdFileUsageWatch?: boolean };

/*
  The remembered answer is dropped the moment any content that can show a file changes — on this
  instance or (through the live relay) any other. Without this, an image pasted into a card would
  be listed as "unused" for half a minute, which is exactly when someone tidying up would see it.
*/
const CONTENT_AREAS = new Set(["projects", "cards", "notes", "docs", "memory", "sop", "log", "boards", "trash", "roadmap", "drive", "claude", "settings"]);
function watchContent(): void {
  if (g.__phdFileUsageWatch) return;
  g.__phdFileUsageWatch = true;
  subscribe((ev) => { if (CONTENT_AREAS.has(ev.area)) g.__phdFileUsage = undefined; });
}

/**
 * attachment id → the places that show it. Remembered for 30 seconds (a Files page that re-sorts
 * must not re-read the workspace).
 * >>> Anything that DELETES based on this passes `fresh: true`: a file pasted a second ago must
 * never be removed on the strength of a half-minute-old answer.
 * >>> Throws `UsageUnknown` when any part of the workspace could not be read. A listing that failed
 * is NOT an empty listing: treating it as one is how every image of a project gets deleted after
 * one transient error.
 */
export async function usageIndex(fresh = false): Promise<Map<string, UsedIn[]>> {
  watchContent();
  const now = Date.now();
  if (!fresh && g.__phdFileUsage && now - g.__phdFileUsage.at < 30_000) return g.__phdFileUsage.map;
  const map = await scanUsage();
  g.__phdFileUsage = { at: now, map };
  return map;
}

export function forgetUsage(): void {
  g.__phdFileUsage = undefined;
}

/*
  WHAT IS READ — every place an image URL can be saved, because "unused" is only true if ALL of
  them were looked at:
    1. every table of the data store, every row, every text column — cards and their history and
       feedback, notes, docs, memory (removed entries too: they can be restored), SOP, the whole
       log, roadmap, cheatsheets, connection notes, groups, shortcuts, and the bin's snapshots
       (a restored card must come back with its pictures). A table added later is read too;
       only the counters and the stored secrets are never opened;
    2. documents kept in the object store: project prompt templates, feature notes, the product
       (resource) docs, and every text file in the Drive;
    3. Claude Code sessions: the images each one's turns show (see `attachmentIds` in claude/sync.ts).

  WHAT IT COSTS (Firestore): one document read per row, page by page. Whole-table reads page by
  OFFSET, and Firestore bills the rows an offset skips, so a table of N rows costs about
  N + N²/(2·page) reads — a 20,000-row log at 1,000 a page is ~220,000 reads (≈ $0.13 at list
  price). Plus one object read per template, feature-notes file, product doc and Drive text file,
  one read per Claude session (and its turns once, for a session synced before its image list was
  kept). Memory stays at one page of rows. It runs once a day (housekeeping), before every delete,
  and when someone opens Files (reused for 30 s unless content changes).
*/

/** Never opened by the scan: counters hold numbers, the other two hold credentials. */
const NOT_CONTENT = new Set(["counters", "api_keys", "forge_credentials"]);
/** Rows per page. Smaller where one row can be large (a project's file index, a bin snapshot, a long doc). */
const PAGE: Record<string, number> = { projects: 20, trash: 50, project_notes: 100, project_docs: 200, project_cheatsheets: 100, cards: 500 };
const DEFAULT_PAGE = 1000;
/** A listing that comes back this full may be cut short — and a cut-short listing cannot prove "unused". */
const LIST_MAX = 20_000;
const SESSION_PAGE = 200;
const TURN_PAGE = 500;

interface WholeTables { rawTables(): Promise<string[]>; rawRead(table: string, offset: number, limit: number): Promise<Row[]> }

const text = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

/**
 * Every row of a table, each once.
 * >>> Offset pages slide when a row before the current page is deleted mid-scan, and the row that
 * slid past would never be read — with its images then deleted while it still shows them. So each
 * page overlaps the previous one by a row; when a page no longer starts on a row already seen, the
 * read steps back until it does.
 */
async function* tableRows(store: WholeTables, table: string): AsyncGenerator<Row> {
  const page = PAGE[table] ?? DEFAULT_PAGE;
  const seen = new Set<string>();
  let offset = 0;
  for (let reads = 0; ; ) {
    let rows = await store.rawRead(table, offset, page);
    reads++;
    while (seen.size && rows.length && !seen.has(text(rows[0].id ?? rows[0].name)) && offset > 0) {
      offset = Math.max(0, offset - page);
      rows = await store.rawRead(table, offset, page);
      reads++;
    }
    if (reads > 3 * (seen.size / Math.max(1, page - 1)) + 20) throw new Error(`${table} kept changing while it was read`);
    for (const r of rows) {
      const k = text(r.id ?? r.name);
      if (seen.has(k)) continue;
      seen.add(k);
      yield r;
    }
    if (rows.length < page) return;
    offset += rows.length - 1;
  }
}

type Place = Omit<UsedIn, "id"> & { id: string };

/** Where a row of `table` is shown, in the words of the Files page. Cards are resolved to their project after the scan. */
function placeOf(table: string, r: Row): Place {
  const id = text(r.id);
  const projectId = text(r.project_id) || null;
  switch (table) {
    case "projects": return { type: "doc", id, label: `${short(text(r.name))} — overview`, projectId: id };
    case "project_notes": return { type: "note", id, label: short(text(r.title)), projectId };
    case "project_docs": return { type: "doc", id, label: short(text(r.title)), projectId };
    case "project_memory": return { type: "memory", id, label: `${short(text(r.content))}${r.deleted_at ? " (removed)" : ""}`, projectId };
    case "project_sop": return { type: "sop", id, label: `SOP ${Number(r.position) + 1}: ${short(text(r.text), 40)}`, projectId };
    case "project_log": return { type: "log", id, label: short(text(r.action)), projectId };
    case "project_roadmap": return { type: "doc", id, label: `Roadmap: ${short(text(r.title))}`, projectId };
    case "project_cheatsheets": return { type: "doc", id, label: `Cheatsheet: ${short(text(r.library))}`, projectId };
    case "app_connections": return { type: "doc", id, label: `Connection note: ${short(text(r.note), 40)}`, projectId };
    case "trash": return { type: "doc", id, label: `Bin: ${short(text(r.label))}`, projectId };
    case "project_groups": return { type: "doc", id, label: `Group: ${short(text(r.name))}`, projectId: null };
    case "abbreviations": return { type: "doc", id, label: `Shortcut $${short(text(r.key), 30)}`, projectId: null };
    case "cards": return { type: "card", id, label: `${r.ref ? `#${text(r.ref)} ` : ""}${short(text(r.title))}`, projectId: null };
    case "card_moves": return { type: "card", id, label: "card history", projectId: null };
    default: return { type: "doc", id, label: `${table.replace(/_/g, " ")} ${id}`, projectId };
  }
}

const isTextFile = (contentType: string, name: string): boolean =>
  /^(text\/|application\/json)/i.test(contentType) || /\.(md|markdown|txt)$/i.test(name);

async function scanUsage(): Promise<Map<string, UsedIn[]>> {
  const map = new Map<string, UsedIn[]>();
  const note = (value: unknown, where: Place) => {
    const s = text(value);
    if (!s.includes("/api/uploads/")) return;
    for (const m of s.matchAll(UPLOAD_REF)) {
      const list = map.get(m[1]) ?? [];
      if (!list.some((u) => u.type === where.type && u.id === where.id)) list.push(where);
      map.set(m[1], list);
    }
  };
  const step = async <T>(where: string, fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) { throw e instanceof UsageUnknown ? e : new UsageUnknown(where, e); }
  };

  /* 1. the data store, table by table */
  const store = (await step("the data store", () => getStore())) as DataStore & Partial<WholeTables>;
  if (typeof store.rawTables !== "function" || typeof store.rawRead !== "function") throw new UsageUnknown("the data store", "it cannot be read table by table");
  const whole = store as DataStore & WholeTables;
  const projectName = new Map<string, string>();
  const boardProject = new Map<string, string | null>();
  const laneBoard = new Map<string, string>();
  const cardInfo = new Map<string, { label: string; lane: string }>();
  const cardPlaces: Array<{ place: Place; card: string }> = [];
  const textFiles: Array<{ key: string; name: string; id: string }> = [];
  for (const table of await step("the list of tables", () => whole.rawTables())) {
    if (NOT_CONTENT.has(table)) continue;
    await step(`the ${table.replace(/_/g, " ")} table`, async () => {
      for await (const r of tableRows(whole, table)) {
        const id = text(r.id);
        if (table === "projects") projectName.set(id, text(r.name));
        else if (table === "boards") boardProject.set(id, text(r.project_id) || null);
        else if (table === "board_columns") laneBoard.set(id, text(r.board_id));
        else if (table === "cards") cardInfo.set(id, { label: placeOf(table, r).label, lane: text(r.column_id) });
        else if (table === "drive_nodes" && r.kind === "file" && typeof r.object_key === "string" && isTextFile(text(r.content_type), text(r.name))) {
          textFiles.push({ key: r.object_key, name: text(r.name), id });
        }
        let place: Place | null = null;
        for (const v of Object.values(r)) {
          if (typeof v !== "string" || !v.includes("/api/uploads/")) continue;
          if (!place) {
            place = placeOf(table, r);
            if (table === "cards") cardPlaces.push({ place, card: id });
            else if (table === "card_moves") cardPlaces.push({ place, card: text(r.card_id) });
          }
          note(v, place);
        }
      }
    });
  }
  // A card's project is its board's; its history is labelled with the card.
  for (const { place, card } of cardPlaces) {
    const c = cardInfo.get(card);
    if (place.label === "card history") place.label = c ? `${c.label} — history` : "a removed card's history";
    place.projectId = c ? boardProject.get(laneBoard.get(c.lane) ?? "") ?? null : null;
  }

  /* 2. documents in the object store */
  const objects = getObjectStore();
  for (const f of textFiles) {
    const buf = await step(`the Drive file "${f.name}"`, () => objects.get(f.key));
    if (buf) note(buf.toString("utf8"), { type: "doc", id: f.id, label: `Drive: ${short(f.name)}`, projectId: null });
  }
  const stored: Array<{ prefix: string; place: (rest: string) => Place }> = [
    { prefix: "prompt-templates/", place: (rest) => { const [pid, app] = rest.replace(/\.json$/, "").split("__app-"); return { type: "doc", id: `prompt:${rest}`, label: `Prompt template — ${short(projectName.get(pid) ?? pid)}${app ? ` (${app})` : ""}`, projectId: projectName.has(pid) ? pid : null }; } },
    { prefix: "feature-docs/", place: (rest) => { const [pid, app] = rest.replace(/\.json$/, "").split("__"); return { type: "doc", id: `features:${rest}`, label: `Feature notes — ${short(projectName.get(pid) ?? pid)}${app ? ` (${app})` : ""}`, projectId: projectName.has(pid) ? pid : null }; } },
    { prefix: "gcp-docs/", place: (rest) => ({ type: "doc", id: `resource:${rest}`, label: `Resource: ${rest.replace(/\.md$/, "")}`, projectId: null }) },
  ];
  for (const { prefix, place } of stored) {
    const listed = await step(`the stored ${prefix.slice(0, -1)}`, () => objects.list(prefix, LIST_MAX));
    if (listed.length >= LIST_MAX) throw new UsageUnknown(`the stored ${prefix.slice(0, -1)}`, `more than ${LIST_MAX} files`);
    for (const o of listed) {
      const buf = await step(o.key, () => objects.get(o.key));
      if (buf) note(buf.toString("utf8"), place(o.key.slice(prefix.length)));
    }
  }

  /* 3. Claude Code sessions */
  await step("the Claude Code sessions", async () => {
    const docs = await getDocStore();
    const seen = new Set<string>();
    for (let cursor = ""; ; ) {
      // Paged on `startedAt` (set once, never changes); ties across a page boundary are read twice and counted once.
      const page = await docs.query<SessionDoc>(CLAUDE_SESSIONS, { where: [["startedAt", ">=", cursor]], orderBy: ["startedAt", "asc"], limit: SESSION_PAGE });
      let added = 0;
      for (const s of page) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        added++;
        const where: Place = { type: "doc", id: s.id, label: `Claude Code session: ${short(s.title)}`, projectId: s.projectId ?? null };
        for (const id of await sessionImages(docs, s)) {
          const list = map.get(id) ?? [];
          if (!list.some((u) => u.id === s.id)) list.push(where);
          map.set(id, list);
        }
      }
      if (page.length < SESSION_PAGE) break;
      if (!added) throw new Error(`more than ${SESSION_PAGE} sessions share one start time`);
      cursor = page[page.length - 1].startedAt;
    }
  });
  return map;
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
    const [attachments, usage] = await Promise.all([listAttachments(), usageIndex()]);
    const sessionIds = [...new Set(attachments.map((a) => a.sessionId).filter((s): s is string => Boolean(s)))].slice(0, 200);
    const docs = await getDocStore();
    const titles = new Map<string, string | null>();
    await Promise.all(sessionIds.map(async (id) => { titles.set(id, (await docs.get<{ title?: string | null }>(CLAUDE_SESSIONS, id).catch(() => null))?.title ?? null); }));
    for (const a of attachments) {
      const usedIn = usage.get(a.id) ?? [];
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
  const usage = list.some((x) => x?.kind === "attachment") && !force ? await usageIndex(true) : null;
  for (const x of list) {
    const id = typeof x?.id === "string" ? x.id : "";
    const kind = x?.kind as FileKind;
    if (!id || (kind !== "attachment" && kind !== "asset" && kind !== "drive")) continue;
    try {
      if (kind === "attachment") {
        if (!ATTACHMENT_ID.test(id)) { out.skipped.push({ kind, id, reason: "not a file" }); continue; }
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
  const usage = await usageIndex(true);
  const cutoff = new Date(Date.now() - Math.max(0, opts.olderThanDays) * 86_400_000).toISOString();
  const docs = await getDocStore();
  let deleted = 0, bytes = 0;
  for (const a of await listAttachments()) {
    if (opts.projectId !== undefined && a.projectId !== opts.projectId) continue;
    if (a.createdAt > cutoff || (usage.get(a.id)?.length ?? 0) > 0) continue;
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
export interface HousekeepingReport { attachments: { deleted: number; bytes: number; error?: string }; bin: { purged: number; objects: number }; at: string }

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
      const keys = await store.purgeTrash(entry.id).catch(() => [] as string[]);
      for (const k of keys) await objects.delete(k).catch(() => {});
      bin.purged++;
      bin.objects += keys.length;
    }
  }
  const report: HousekeepingReport = { attachments, bin, at: new Date().toISOString() };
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
