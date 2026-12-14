import "server-only";
import { createHash } from "node:crypto";
import { getDocStore, getObjectStore, getStore } from "../store";
import { setMany } from "../store/docs";
import { CLAUDE_SESSIONS, claudeFiles, claudeParts, claudeTurns } from "../store/collections";
import { publish } from "../live";
import { attachmentUrl, saveAttachment } from "../attachments";
import { DEVICE_ID, cleanPath, getDevice, resolveProject, touchDevice } from "../devices";
import type { ClaudeSession } from "./sessions";
import { endsOnLineBoundary, parseChunk } from "./transcript";

/**
 * Receive a piece of a Claude Code transcript from a device and make it readable everywhere.
 *
 * The device sends the transcript file INCREMENTALLY: "here are bytes N…M of session S". For
 * each piece this
 *   1. checks it is the piece expected next (`offset === session.byteCount`),
 *   2. stores the raw bytes (ObjectStore `claude/sessions/<id>/<part>.jsonl`) — the archive,
 *   3. parses it into turns (DocStore `claudeTurns/<id>`) — the readable view,
 *   4. files any image the person pasted into Claude Code as an attachment of the project,
 *   5. updates the session row and tells every open dashboard.
 *
 * >>> IDEMPOTENT AND RESUMABLE BY CONSTRUCTION. The offset is the contract: a piece that does not
 * start where the stored copy ends is refused with `409 { expectedOffset }`, and the device simply
 * continues from there. A retry after a lost response, two hooks firing at once, a laptop that
 * slept mid-upload — all end the same way, with each byte stored once.
 * >>> The piece's slot is CLAIMED atomically before anything is written (`create` of the part
 * document keyed by its offset): of two simultaneous uploads of the same piece, exactly one
 * proceeds and the other is told where the session now ends.
 *
 * >>> RESTRICTION: the transcript is DATA. It contains whatever the model read — file contents,
 * command output, text from web pages. Nothing in it is interpreted here beyond its JSON shape.
 */

export const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
/**
 * One line may be longer than a chunk: a pasted screenshot is base64 inside a single JSON line,
 * and half a line is not JSON, so it cannot be split. Such a line is accepted when it is sent
 * ALONE. Without this, a session with one large paste could never be uploaded past that point —
 * and that image is exactly a file the owner expects to find under Files.
 */
export const MAX_LINE_BYTES = 24 * 1024 * 1024;
export const SESSION_ID = /^[A-Za-z0-9._-]{8,120}$/;

export interface SyncInput {
  deviceId?: unknown; sessionId?: unknown; cwd?: unknown; projectId?: unknown; gitBranch?: unknown; model?: unknown;
  offset?: unknown; chunk?: unknown; event?: unknown;
}

export type SyncResult =
  | { ok: true; byteCount: number; turnCount: number; projectId: string | null; added: number }
  /** `busy` = this very piece is being stored by another request right now: stop, it will be there on the next run */
  | { ok: false; status: 409; expectedOffset: number; busy?: boolean }
  | { ok: false; status: 400 | 403 | 404; error: string };

type SessionDoc = Omit<ClaudeSession, "id"> & { lastUploadAt: string };

const pad = (n: number, width: number) => String(n).padStart(width, "0");
const str = (v: unknown, max: number): string | null => {
  const s = (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  return s || null;
};

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export async function applySync(input: SyncInput, by: string): Promise<SyncResult> {
  const sessionId = typeof input.sessionId === "string" && SESSION_ID.test(input.sessionId) ? input.sessionId : null;
  if (!sessionId) return { ok: false, status: 400, error: "sessionId is required" };
  const deviceId = typeof input.deviceId === "string" && DEVICE_ID.test(input.deviceId) ? input.deviceId : null;
  if (!deviceId) return { ok: false, status: 400, error: "deviceId is required — run `phd login` on this machine" };
  const chunk = typeof input.chunk === "string" ? input.chunk : "";
  const offset = Number(input.offset);
  if (!Number.isInteger(offset) || offset < 0) return { ok: false, status: 400, error: "offset must be a whole number of bytes" };
  const bytes = Buffer.byteLength(chunk, "utf8");
  const oneLine = chunk.indexOf("\n") === chunk.length - 1;
  if (bytes > (oneLine ? MAX_LINE_BYTES : MAX_CHUNK_BYTES)) {
    return { ok: false, status: 400, error: oneLine
      ? `line too large (${bytes} bytes; a single line may be up to ${MAX_LINE_BYTES})`
      : `chunk too large (${bytes} bytes; limit ${MAX_CHUNK_BYTES} — a longer single line must be sent alone)` };
  }
  if (!endsOnLineBoundary(chunk)) return { ok: false, status: 400, error: "a chunk must end on a line boundary (whole JSONL lines)" };

  const docs = await getDocStore();
  const device = await getDevice(deviceId);
  if (!device) return { ok: false, status: 404, error: "unknown device — run `phd login` on this machine" };
  touchDevice(deviceId);

  const existing = await docs.get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  const have = existing?.byteCount ?? 0;
  if (offset !== have) return { ok: false, status: 409, expectedOffset: have };

  const now = new Date().toISOString();
  const event = input.event === "end" ? "end" : null;

  // Which project? What the device says (when that project exists), else what the session already
  // had, else whatever this folder resolves to.
  const store = await getStore();
  const cwd = cleanPath(input.cwd) ?? existing?.cwd ?? null;
  let projectId = existing?.projectId ?? null;
  if (typeof input.projectId === "string" && input.projectId && (await store.getProject(input.projectId))) projectId = input.projectId;
  if (!projectId && cwd) projectId = (await resolveProject({ cwd, deviceId }))?.project.id ?? null;

  if (!bytes) {
    // Nothing new to store — but "the session ended" (or a project that was linked since) is still news.
    if (existing && (event || projectId !== existing.projectId)) {
      await docs.patch(CLAUDE_SESSIONS, sessionId, { ...(event ? { status: "ended" } : {}), projectId, lastUploadAt: now });
      publish({ area: "claude", action: event ? "end" : "sync", projectId, entityId: sessionId, by: device.name });
    }
    return { ok: true, byteCount: have, turnCount: existing?.turnCount ?? 0, projectId, added: 0 };
  }

  // Claim this piece. The id is its offset, so a second upload of the same bytes loses here.
  const part = existing?.parts ?? 0;
  const key = `claude/sessions/${sessionId}/${pad(part, 6)}.jsonl`;
  const claim = { part, offset, bytes, key, deviceId, at: now };
  if (!(await docs.create(claudeParts(sessionId), pad(offset, 15), claim))) {
    const fresh = await docs.get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
    if ((fresh?.byteCount ?? 0) !== offset) return { ok: false, status: 409, expectedOffset: fresh?.byteCount ?? 0 };
    // The slot is claimed but the session never advanced past it. Either another upload of this
    // same piece is in flight right now, or one died half-way (an instance was stopped). A claim
    // older than a minute is the second case: take it over — every write below is keyed by the
    // offset / sequence number, so redoing the piece overwrites and cannot duplicate.
    const held = await docs.get<{ at?: string }>(claudeParts(sessionId), pad(offset, 15));
    if (held?.at && Date.now() - Date.parse(held.at) < 60_000) return { ok: false, status: 409, expectedOffset: offset, busy: true };
    await docs.set(claudeParts(sessionId), pad(offset, 15), claim);
  }
  await getObjectStore().put(key, chunk, "application/x-ndjson");

  const parsed = parseChunk(chunk);
  const firstSeq = existing?.turnCount ?? 0;
  const rows: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (let i = 0; i < parsed.turns.length; i++) {
    const t = parsed.turns[i];
    const attachments: string[] = [];
    for (const img of t.images) {
      try {
        const a = await saveAttachment({
          bytes: Buffer.from(img.data, "base64"), ext: EXT[img.mediaType], name: `Pasted into Claude Code`,
          projectId, source: "claude", sessionId, uploadedBy: device.name, dedupe: true, createdAt: t.ts,
        });
        attachments.push(attachmentUrl(a.id));
      } catch { /* one unreadable image must not lose the turn */ }
    }
    const seq = firstSeq + i;
    rows.push({ id: pad(seq, 8), data: { seq, role: t.role, text: t.text, tools: t.tools, ts: t.ts, uuid: t.uuid, attachments } });
  }
  await setMany(docs, claudeTurns(sessionId), rows);

  const doc: SessionDoc = {
    projectId,
    deviceId,
    deviceName: device.name,
    devices: [...new Set([...(existing?.devices ?? []), deviceId])].slice(-20),
    cwd: cwd ?? parsed.cwd,
    gitBranch: str(input.gitBranch, 200) ?? parsed.gitBranch ?? existing?.gitBranch ?? null,
    title: existing?.title ?? parsed.title,
    model: str(input.model, 80) ?? parsed.model ?? existing?.model ?? null,
    startedAt: existing?.startedAt ?? parsed.firstTs ?? now,
    lastActivityAt: parsed.lastTs && parsed.lastTs > (existing?.lastActivityAt ?? "") ? parsed.lastTs : existing?.lastActivityAt ?? now,
    status: event ? "ended" : "active",
    turnCount: firstSeq + rows.length,
    lineCount: (existing?.lineCount ?? 0) + parsed.lines,
    byteCount: have + bytes,
    parts: part + 1,
    lastUploadAt: now,
  };
  await docs.set(CLAUDE_SESSIONS, sessionId, { ...doc });
  publish({ area: "claude", action: event ? "end" : "sync", projectId, entityId: sessionId, by: device.name });
  if (rows.some((r) => (r.data.attachments as string[]).length)) publish({ area: "attachments", action: "create", projectId, entityId: null, by: device.name });
  return { ok: true, byteCount: doc.byteCount, turnCount: doc.turnCount, projectId, added: rows.length };
}

export interface StoredTurn { seq: number; role: "user" | "assistant"; text: string; tools: string[]; ts: string | null; uuid: string | null; attachments: string[] }

/** Turns of a session in order, starting after `after` (a seq; -1 = from the beginning). */
export async function listTurns(sessionId: string, after = -1, limit = 200): Promise<StoredTurn[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  const rows = await (await getDocStore()).query<StoredTurn>(claudeTurns(sessionId), {
    where: [["seq", ">", after]], orderBy: ["seq", "asc"], limit: Math.min(Math.max(limit, 1), 1000),
  });
  return rows.map((r) => ({ seq: r.seq, role: r.role, text: r.text, tools: r.tools ?? [], ts: r.ts ?? null, uuid: r.uuid ?? null, attachments: r.attachments ?? [] }));
}

/** The newest `limit` turns, oldest first — what a "pick up where I left off" reader wants. */
export async function lastTurns(sessionId: string, limit = 20): Promise<StoredTurn[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  const rows = await (await getDocStore()).query<StoredTurn>(claudeTurns(sessionId), { orderBy: ["seq", "desc"], limit: Math.min(Math.max(limit, 1), 200) });
  return rows.reverse().map((r) => ({ seq: r.seq, role: r.role, text: r.text, tools: r.tools ?? [], ts: r.ts ?? null, uuid: r.uuid ?? null, attachments: r.attachments ?? [] }));
}

/** The whole raw transcript, parts in upload order. null = nothing stored. */
export async function rawTranscript(sessionId: string): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const parts = await (await getDocStore()).query<{ key: string; offset: number }>(claudeParts(sessionId), { orderBy: ["offset", "asc"], limit: 5000 });
  if (!parts.length) return null;
  const objects = getObjectStore();
  const out: string[] = [];
  for (const p of parts) {
    const buf = await objects.get(p.key);
    if (buf) out.push(buf.toString("utf8"));
  }
  return out.join("");
}

/** Drop the synced copy of a session: turns, parts, raw bytes and the row. Attachments stay (they are listed under Files). */
export async function forgetSession(sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false;
  const docs = await getDocStore();
  const s = await docs.get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  const parts = await docs.query<{ key: string }>(claudeParts(sessionId), { limit: 5000 });
  const objects = getObjectStore();
  for (const p of parts) await objects.delete(p.key).catch(() => {});
  await docs.deleteWhere(claudeParts(sessionId));
  await docs.deleteWhere(claudeTurns(sessionId));
  await docs.delete(CLAUDE_SESSIONS, sessionId);
  if (s) publish({ area: "claude", action: "delete", projectId: s.projectId, entityId: sessionId, by: null });
  return Boolean(s);
}

/* ── `.claude` memory files and skills a device has ───────────────────────────────────── */

export interface ClaudeFile { id: string; kind: "memory" | "skill"; project: string | null; name: string; rel: string; description: string | null; content: string | null; size: number; updatedAt: string }

const FILE_CAP = 200_000;

/** Replace what a device reported: its memory files (with content) and skill descriptors (names only). */
export async function saveClaudeFiles(deviceId: string, files: unknown): Promise<number> {
  const docs = await getDocStore();
  const list = Array.isArray(files) ? files.slice(0, 400) : [];
  const now = new Date().toISOString();
  const rows: Array<{ id: string; data: Record<string, unknown> }> = [];
  const seen = new Set<string>();
  for (const f of list as Record<string, unknown>[]) {
    if (!f || typeof f !== "object") continue;
    const kind = f.kind === "skill" ? "skill" : f.kind === "memory" ? "memory" : null;
    const rel = str(f.rel, 400);
    if (!kind || !rel) continue;
    // The document id must be a safe token; the readable path is kept in `rel`.
    // A digest, not the path itself cut to length: two long paths that share a prefix must not collide.
    const id = `${kind}-${createHash("sha256").update(`${str(f.project, 200) ?? ""}|${rel}`).digest("hex").slice(0, 40)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const content = kind === "memory" && typeof f.content === "string" ? f.content.slice(0, FILE_CAP) : null;
    rows.push({ id, data: { kind, project: str(f.project, 200), name: str(f.name, 200) ?? rel, rel, description: str(f.description, 600), content, size: content ? Buffer.byteLength(content) : 0, updatedAt: now } });
  }
  // Replace, not merge: a file deleted on the machine must disappear here too.
  await docs.deleteWhere(claudeFiles(deviceId));
  await setMany(docs, claudeFiles(deviceId), rows);
  return rows.length;
}

export async function listClaudeFiles(deviceId: string): Promise<ClaudeFile[]> {
  if (!DEVICE_ID.test(deviceId)) return [];
  const rows = await (await getDocStore()).query<Omit<ClaudeFile, "id">>(claudeFiles(deviceId), { limit: 1000 });
  return rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.rel.localeCompare(b.rel));
}
