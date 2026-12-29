import "server-only";
import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { getDocStore, getObjectStore } from "./store";
import { changeDoc, compareStrings, type DocQuery, type DocRow } from "./store/docs";
import { ATTACHMENTS, SETTINGS } from "./store/collections";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "./sanitize";
import { OCTET, mediaType, ownType } from "./contentType";
import { short } from "./fileName";
import { storable } from "./search/text";

/**
 * Attachments — every file that entered through a prompt or an editor: an image pasted into a
 * card, dropped into a note, picked in the prompt builder, or pasted into Claude Code itself
 * (those arrive with the session's transcript — see lib/claude/sync.ts).
 *
 * >>> WHY they have a record: these files used to be anonymous objects under `rich/` — nothing
 * said which project one belonged to, who put it there, or whether anything still showed it. The
 * owner asked to SEE them per project and delete what is not needed; that needs a row per file.
 * The bytes stay where they always were (`rich/<id>`, served by `/api/uploads/<id>`), so content
 * saved before this existed still renders.
 *
 * >>> RESTRICTION: images only, ≤ 10 MB (an SVG ≤ 2 MB), SVG scrubbed before it is stored. The id is generated
 * here (or derived from the content hash for transcript images) — a client never chooses a key.
 */

export type AttachmentSource = "paste" | "drop" | "pick" | "api" | "claude";
const SOURCES: readonly AttachmentSource[] = ["paste", "drop", "pick", "api", "claude"];

export interface AttachmentDoc {
  /** object-store key: `rich/<id>` */
  key: string;
  projectId: string | null;
  /** `projectId` is null because a person chose "No project", and not because nobody knew the project. */
  noProject?: boolean;
  /** the file's original name, for people */
  name: string;
  contentType: string;
  size: number;
  source: AttachmentSource;
  /** Claude Code session it came from, when source is "claude" */
  sessionId: string | null;
  uploadedBy: string;
  createdAt: string;
  /** when the file was found without a record (`reconcileAttachments`). The clean-up counts its days from then. */
  foundAt?: string;
}
export type Attachment = DocRow<AttachmentDoc>;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
};
const EXT_FOR: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };

export const ATTACHMENT_ID = /^[A-Za-z0-9_-]{6,80}\.(png|jpe?g|gif|webp|svg)$/;

export function attachmentUrl(id: string): string {
  return `/api/uploads/${id}`;
}

export function asSource(v: unknown): AttachmentSource {
  return SOURCES.includes(v as AttachmentSource) ? (v as AttachmentSource) : "paste";
}

/** A browser sends it along with the picture. It is only shown, so a longer one is shortened as in the Drive. */
const cleanName = (v: unknown, fallback: string): string =>
  short((typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f/\\]/g, " ").trim(), 160) || fallback;

/**
 * Which image type is this upload? From the file name's extension first, then the declared content type.
 * >>> RESTRICTION: the declared type only ever PICKS one of the extensions above (a pasted image may
 * have no name) — it is never stored itself: the record's type is IMAGE_TYPES[ext], so `text/html` is
 * refused and any spelling of an SVG type is scrubbed like an .svg. Both tables are read by own key
 * only (lib/contentType `ownType`): `x.constructor` or a `__proto__` header is not an image.
 */
export function imageExt(name: string, contentType: string): string | null {
  const fromName = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (ownType(IMAGE_TYPES, fromName)) return fromName === "jpeg" ? "jpg" : fromName;
  return ownType(EXT_FOR, mediaType(contentType)) ?? null;
}

/** The stored type of an attachment extension, or undefined when it is not one. */
export function imageTypeFor(ext: string): string | undefined {
  return ownType(IMAGE_TYPES, ext);
}

export interface NewAttachment {
  bytes: Buffer;
  ext: string;
  name?: unknown;
  projectId?: string | null;
  source?: unknown;
  sessionId?: string | null;
  uploadedBy: string;
  /** set → the id is derived from the content, so storing the same image twice is one file */
  dedupe?: boolean;
  createdAt?: string | null;
}

/** Store an image and its record. Returns the record (an existing one when `dedupe` found the same bytes). */
export async function saveAttachment(input: NewAttachment): Promise<Attachment> {
  const contentType = imageTypeFor(input.ext);
  if (!contentType) throw new Error("not an image type");
  // >>> RESTRICTION: the routes refuse this first with a 413; repeated here so no caller can scrub a huge SVG.
  if (input.ext === "svg" && input.bytes.length > MAX_SVG_BYTES) throw new Error(SVG_TOO_LARGE);
  const docs = await getDocStore();
  const id = `${input.dedupe ? `c${createHash("sha256").update(input.bytes).digest("hex").slice(0, 30)}` : nanoid()}.${input.ext}`;
  if (input.dedupe) {
    const existing = await docs.get<AttachmentDoc>(ATTACHMENTS, id);
    if (existing) return existing;
  }
  const data: Buffer | string = input.ext === "svg" ? sanitizeSvg(input.bytes.toString("utf8")) : input.bytes;
  const key = `rich/${id}`;
  await getObjectStore().put(key, data, contentType);
  const doc: AttachmentDoc = {
    key,
    projectId: input.projectId ?? null,
    name: cleanName(input.name, id),
    contentType,
    size: typeof data === "string" ? Buffer.byteLength(data) : data.length,
    source: asSource(input.source),
    sessionId: input.sessionId ?? null,
    uploadedBy: storable(input.uploadedBy, 80),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  await docs.set(ATTACHMENTS, id, { ...doc });
  return { ...doc, id };
}

export async function getAttachment(id: string): Promise<Attachment | null> {
  if (!ATTACHMENT_ID.test(id)) return null;
  return (await getDocStore()).get<AttachmentDoc>(ATTACHMENTS, id);
}

/** Rows per listing query; a full page is always followed by the next. */
const LIST_PAGE = 1000;

/**
 * EVERY attachment record (or every one that matches `where`), read in pages in document-id order.
 * >>> WHY paged: one query capped at 5,000 meant housekeeping never looked past the first 5,000
 * attachments, so an unused file beyond them was kept for ever.
 * >>> WHY by document id and not by createdAt: a transcript image takes its createdAt from the
 * turn that carried it, and the device chooses that time. One sync could give 10,000 images the
 * same time, and a run of equal times that long could not be paged past, so the Files page and
 * housekeeping failed for everyone. An id is unique, so a page never ends inside a tie and each
 * page is one query (`afterId`, the cursor the store's contract provides for this). Callers sort.
 * >>> RESTRICTION: all rows or an error, never a partial list — cleanAttachments deletes from this
 * list, and one cut short by a failed page must delete nothing.
 */
async function allAttachments(where?: DocQuery["where"]): Promise<Attachment[]> {
  const docs = await getDocStore();
  const rows: Attachment[] = [];
  for (let after = ""; ;) {
    const page: Attachment[] = await docs.query<AttachmentDoc>(ATTACHMENTS, { ...(where ? { where } : {}), afterId: after, limit: LIST_PAGE });
    rows.push(...page);
    if (page.length < LIST_PAGE) return rows;
    const last = page[page.length - 1].id;
    // A store that hands back a page that does not move forward would otherwise loop for ever.
    if (compareStrings(last, after) <= 0) throw new Error("The attachment list could not be read page by page. Nothing was changed.");
    after = last;
  }
}

/** Newest first. A record without a usable time sorts last instead of breaking the whole list. */
const byNewest = (a: Attachment, b: Attachment): number =>
  compareStrings(typeof b.createdAt === "string" ? b.createdAt : "", typeof a.createdAt === "string" ? a.createdAt : "");

/** `projectId` undefined = all; null = the ones filed under no project. */
export async function listAttachments(projectId?: string | null): Promise<Attachment[]> {
  // An equality filter in id order needs no composite index (store/docs.ts), so a project's list reads only its own rows.
  const rows = await allAttachments(projectId === undefined ? undefined : [["projectId", "==", projectId]]);
  return rows.sort(byNewest);
}

/** File it under a project. null: a person chose "No project", and the search for where it is used leaves it there (#card1571). */
export async function setAttachmentProject(id: string, projectId: string | null): Promise<boolean> {
  if (!ATTACHMENT_ID.test(id)) return false;
  return (await getDocStore()).patch(ATTACHMENTS, id, { projectId, noProject: !projectId });
}

/** Delete the bytes and the record. For good — an attachment has no bin. */
export async function deleteAttachment(id: string): Promise<boolean> {
  if (!ATTACHMENT_ID.test(id)) return false;
  const docs = await getDocStore();
  const a = await docs.get<AttachmentDoc>(ATTACHMENTS, id);
  // Delete the object even when the record is missing: the point is that the file is gone.
  await getObjectStore().delete(`rich/${id}`).catch(() => {});
  await docs.delete(ATTACHMENTS, id);
  return Boolean(a);
}

/**
 * Give a record to every file under `rich/` that has none (files uploaded before records
 * existed, or brought over by the import). Runs at most once an hour per instance.
 * >>> Without this the Files page would be honest about new uploads and silent about the old
 * ones — which are exactly the ones the owner wants to clean up.
 * `unfiled`: the files under no project, which it has read anyway.
 * >>> WHY `foundAt`: to the wrong database (a deploy that named another one, a backup older than the picture) every old file
 * looks new and unused. It has the full time of the retention again, in which somebody can notice (#card1998).
 */
const g = globalThis as unknown as { __phdAttachReconciled?: number };

export async function reconcileAttachments(force = false): Promise<{ added: number; unfiled: string[] }> {
  const now = Date.now();
  if (!force && now - (g.__phdAttachReconciled ?? 0) < 3_600_000) return { added: 0, unfiled: [] };
  g.__phdAttachReconciled = now;
  const docs = await getDocStore();
  const objects = await getObjectStore().list("rich/", 5000).catch(() => []);
  if (!objects.length) return { added: 0, unfiled: [] };
  const records = await allAttachments(), known = new Set(records.map((d) => d.id));
  let added = 0;
  for (const o of objects) {
    const id = o.key.slice("rich/".length);
    if (known.has(id) || !ATTACHMENT_ID.test(id)) continue;
    const ext = id.split(".").pop()!.toLowerCase();
    const doc: AttachmentDoc = { key: o.key, projectId: null, name: id, contentType: imageTypeFor(ext) ?? OCTET, size: o.size, source: "paste", sessionId: null, uploadedBy: "unknown", createdAt: o.updatedAt, foundAt: new Date(now).toISOString() };
    if (await docs.create(ATTACHMENTS, id, { ...doc })) added++;
  }
  return { added, unfiled: records.filter((d) => !d.projectId).map((d) => d.id) };
}

/* ── the workspace's retention setting ────────────────────────────────────────────────── */

export interface FileSettings {
  /** unreferenced attachments older than this are removed by housekeeping; 0 = never */
  attachmentRetentionDays: number;
  /** bin entries older than this are purged by housekeeping; 0 = never */
  binRetentionDays: number;
}
export const DEFAULT_FILE_SETTINGS: FileSettings = { attachmentRetentionDays: 30, binRetentionDays: 30 };

export const MAX_DAYS = 3650;
const days = (v: unknown, fallback: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= MAX_DAYS ? n : fallback;
};

const fileSettings = (d: Partial<FileSettings> | null): FileSettings => ({
  attachmentRetentionDays: days(d?.attachmentRetentionDays, DEFAULT_FILE_SETTINGS.attachmentRetentionDays),
  binRetentionDays: days(d?.binRetentionDays, DEFAULT_FILE_SETTINGS.binRetentionDays),
});

export async function getFileSettings(): Promise<FileSettings> {
  return fileSettings(await (await getDocStore()).get<Partial<FileSettings>>(SETTINGS, "files"));
}

/** Changes only what `patch` names: somebody else can have the other number open. */
export async function saveFileSettings(patch: { attachmentRetentionDays?: unknown; binRetentionDays?: unknown }): Promise<FileSettings> {
  const saved = await changeDoc<FileSettings & { updatedAt: string }>(await getDocStore(), SETTINGS, "files", (now) => {
    const cur = fileSettings(now);
    return {
      ...(patch.attachmentRetentionDays !== undefined && { attachmentRetentionDays: days(patch.attachmentRetentionDays, cur.attachmentRetentionDays) }),
      ...(patch.binRetentionDays !== undefined && { binRetentionDays: days(patch.binRetentionDays, cur.binRetentionDays) }),
      updatedAt: new Date().toISOString(),
    };
  });
  return fileSettings(saved);
}
