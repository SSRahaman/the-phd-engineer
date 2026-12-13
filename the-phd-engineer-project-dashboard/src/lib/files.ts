import "server-only";
import { getDocStore, getObjectStore, getStore } from "./store";
import { CLAUDE_SESSIONS, RATE_LIMITS, SETTINGS } from "./store/collections";
import { subscribe } from "./live";
import {
  ATTACHMENT_ID, attachmentUrl, deleteAttachment, getFileSettings, listAttachments, reconcileAttachments, setAttachmentProject,
  type Attachment,
} from "./attachments";
import type { DriveNode, Project } from "./store/types";

/**
 * FILES — one list of everything that was ever uploaded, wherever it came in:
 *   attachment  pasted / dropped into a prompt, a card, a note — or into Claude Code itself
 *   asset       a project's logo, icons and images
 *   drive       a file in the workspace Drive
 *
 * >>> WHY one list: the owner asked to see every uploaded file and delete what is not needed.
 * Three separate screens with three different delete rules is how files get forgotten.
 *
 * >>> "Used" has ONE definition, computed here: an attachment is used when its URL appears in
 * the saved content of a card, note, doc, memory, SOP step or log line. Assets and Drive files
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
  projectId: string;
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

interface Usage { at: number; map: Map<string, UsedIn[]> }
const g = globalThis as unknown as { __phdFileUsage?: Usage; __phdFileUsageWatch?: boolean };

/*
  The remembered answer is dropped the moment any content that can show a file changes — on this
  instance or (through the live relay) any other. Without this, an image pasted into a card would
  be listed as "unused" for half a minute, which is exactly when someone tidying up would see it.
*/
const CONTENT_AREAS = new Set(["projects", "cards", "notes", "docs", "memory", "sop", "log", "boards", "trash"]);
function watchContent(): void {
  if (g.__phdFileUsageWatch) return;
  g.__phdFileUsageWatch = true;
  subscribe((ev) => { if (CONTENT_AREAS.has(ev.area)) g.__phdFileUsage = undefined; });
}

/**
 * attachment id → the places that show it. Built by reading the workspace's content, so it is
 * remembered for 30 seconds (a Files page that re-sorts must not re-read every card).
 * >>> Anything that DELETES based on this passes `fresh: true`: a file pasted a second ago must
 * never be removed on the strength of a half-minute-old answer.
 */
export async function usageIndex(fresh = false): Promise<Map<string, UsedIn[]>> {
  watchContent();
  const now = Date.now();
  if (!fresh && g.__phdFileUsage && now - g.__phdFileUsage.at < 30_000) return g.__phdFileUsage.map;
  const store = await getStore();
  const map = new Map<string, UsedIn[]>();
  const note = (text: unknown, where: UsedIn) => {
    const s = typeof text === "string" ? text : text ? JSON.stringify(text) : "";
    if (!s.includes("/api/uploads/")) return;
    for (const m of s.matchAll(UPLOAD_REF)) {
      const list = map.get(m[1]) ?? [];
      if (!list.some((u) => u.type === where.type && u.id === where.id)) list.push(where);
      map.set(m[1], list);
    }
  };

  for (const p of await store.listProjects()) {
    const pid = p.id;
    note([p.description, p.setupGuide, p.aiPhilosophy, p.uiPhilosophy], { type: "doc", id: pid, label: `${p.name} — overview`, projectId: pid });
    const [boards, notes, docs, memory, sop, log] = await Promise.all([
      store.listBoards(pid).catch(() => []),
      store.listNotes(pid).catch(() => []),
      store.listDocs(pid).catch(() => []),
      store.listMemory(pid).catch(() => []),
      store.listSop(pid).catch(() => []),
      store.listLog(pid, 300).catch(() => []),
    ]);
    for (const b of boards) {
      const full = await store.getBoard(b.id).catch(() => null);
      for (const c of full?.cards ?? []) note(c.body, { type: "card", id: c.id, label: `${c.ref ? `#${c.ref} ` : ""}${short(c.title)}`, projectId: pid });
    }
    for (const n of notes) note([n.content, n.doc, n.header, n.footer], { type: "note", id: n.id, label: short(n.title), projectId: pid });
    for (const d of docs) note(d.content, { type: "doc", id: d.id, label: short(d.title), projectId: pid });
    for (const m of memory) note(m.content, { type: "memory", id: m.id, label: short(m.content), projectId: pid });
    for (const s of sop) note(s.text, { type: "sop", id: s.id, label: `SOP ${s.position + 1}: ${short(s.text, 40)}`, projectId: pid });
    for (const l of log) note(l.action, { type: "log", id: l.id, label: short(l.action), projectId: pid });
  }
  g.__phdFileUsage = { at: now, map };
  return map;
}

export function forgetUsage(): void {
  g.__phdFileUsage = undefined;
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
  const ids = [...new Set(usedIn.map((u) => u.projectId))];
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
 * Remove attachments that nothing shows and that are older than the cut-off.
 * `olderThanDays` 0 = every unused one, whatever its age (a person pressing "Delete unused").
 */
export async function cleanAttachments(opts: { projectId?: string | null; olderThanDays: number }): Promise<{ deleted: number; bytes: number }> {
  const usage = await usageIndex(true);
  const cutoff = new Date(Date.now() - Math.max(0, opts.olderThanDays) * 86_400_000).toISOString();
  let deleted = 0, bytes = 0;
  for (const a of await listAttachments()) {
    if (opts.projectId !== undefined && a.projectId !== opts.projectId) continue;
    if (a.createdAt > cutoff || (usage.get(a.id)?.length ?? 0) > 0) continue;
    await deleteAttachment(a.id);
    deleted++;
    bytes += a.size;
  }
  if (deleted) forgetUsage();
  return { deleted, bytes };
}

/* ── housekeeping ─────────────────────────────────────────────────────────────────────── */

export interface HousekeepingReport { attachments: { deleted: number; bytes: number }; bin: { purged: number; objects: number }; at: string }

/**
 * The daily tidy-up: unused attachments past their retention, and bin entries past theirs
 * (with the bytes they were holding). Each retention set to 0 switches its half off.
 */
export async function runHousekeeping(): Promise<HousekeepingReport> {
  const settings = await getFileSettings();
  await reconcileAttachments(true).catch(() => 0);
  const attachments = settings.attachmentRetentionDays > 0
    ? await cleanAttachments({ olderThanDays: settings.attachmentRetentionDays })
    : { deleted: 0, bytes: 0 };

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
