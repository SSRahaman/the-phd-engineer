import "server-only";
import { createHash } from "node:crypto";
import { getDocStore, getObjectStore, getStore } from "../store";
import { setMany, type DocStore } from "../store/docs";
import { CLAUDE_CLAIMS, CLAUDE_SESSIONS, claudeFiles, claudeParts, claudeTurns } from "../store/collections";
import { publish } from "../live";
import { ATTACHMENT_ID, attachmentUrl, saveAttachment } from "../attachments";
import { DEVICE_ID, cleanPath, getDevice, isWorkspaceOwner, resolveProject, touchDevice, type Device } from "../devices";
import { authRequired } from "../runtime";
import { DEVICE_PAUSED, pausedStatus } from "../auth/policy";
import type { Principal } from "../auth/principal";
import type { ClaudeSession } from "./sessions";
import { noteUsedSkills } from "../skills/used";
import { storable } from "../search/text";
import { MAX_SESSION_SKILLS, endsOnLineBoundary, parseChunk } from "./transcript";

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
 * >>> RESTRICTION: WHO sends a piece matters as much as its offset. A device belongs to the person
 * who registered it, and Claude Code replays a session's lines as that person's own earlier words
 * when it is resumed (`phd pull` + `claude --resume`). So a piece is accepted only from that
 * device's own token or from the same person (`speaksFor`), and only into a session that person's
 * devices started (`continueAs`) — device and session ids are listed to every reader. A session id
 * with no row yet is held for the person who first asked Claude in it, and a removed session's id
 * for its owner (`CLAUDE_CLAIMS`), so neither can be taken by sending it first.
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
/**
 * The most one session may hold. Pieces are streamed out again (`openTranscript`), so this is not
 * about memory: it stops one caller from filling the bucket through a single session, and it is
 * far above a real session (a long day of work with pasted screenshots is tens of MB).
 */
export const MAX_SESSION_BYTES = 512 * 1024 * 1024;
/** Attachment ids kept on a session row (see `attachmentIds`); a session with more is read turn by turn instead. */
export const MAX_INDEXED_ATTACHMENTS = 500;

export interface SyncInput {
  deviceId?: unknown; sessionId?: unknown; cwd?: unknown; projectId?: unknown; gitBranch?: unknown; model?: unknown;
  offset?: unknown; chunk?: unknown; event?: unknown;
}

export type SyncResult =
  | { ok: true; byteCount: number; turnCount: number; projectId: string | null; added: number }
  /** `busy` = this very piece is being stored by another request right now: stop, it will be there on the next run */
  | { ok: false; status: 409; expectedOffset: number; busy?: boolean }
  | { ok: false; status: 400 | 403 | 404 | 413 | 423; error: string; code?: string };

export type SessionDoc = Omit<ClaudeSession, "id"> & {
  lastUploadAt: string;
  /** Where the title comes from (`titled`). Absent on a row synced before it existed: then it is the first prompt. */
  titleRank?: number;
  /**
   * Every attachment this session's turns show, and up to which turn that list is complete. Kept
   * so housekeeping can tell an image a session still shows without reading every turn of every
   * session (lib/files.ts). Absent on a session synced before it existed, and it stops at
   * MAX_INDEXED_ATTACHMENTS images. Whatever comes after `attachmentIdsAt` is read turn by turn.
   */
  attachmentIds?: string[];
  attachmentIdsAt?: number;
  /**
   * device id → when that registration of the device first sent this session (server time). What
   * `sendingDevices` compares a device's `createdAt` with. Absent on a row synced before it existed
   * (then read from the session's stored pieces, which record their device and time).
   */
  deviceSince?: Record<string, string>;
  /**
   * The skills this session used that its project's list already knows (lib/skills/used.ts), so a
   * later piece naming them again costs nothing. At most MAX_SESSION_SKILLS.
   */
  skillNames?: string[];
  /** The ones it used that no project's list has: the session had no project yet, or the list could not be written. */
  skillsWaiting?: string[];
};

const pad = (n: number, width: number) => String(n).padStart(width, "0");
const str = (v: unknown, max: number): string | null => {
  const s = (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return storable(s, max) || null;
};

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/**
 * `ts` as an ISO time, but never later than `nowMs`; null when it is not a time.
 * >>> CLAMPED, not dropped: a machine whose clock runs a few seconds ahead (WSL, a VM, a laptop
 * after sleep) stamps every turn slightly "in the future". Dropping such a time left
 * `lastActivityAt` frozen at the previous upload — the session looked idle, sorted low, and
 * `phd pull` took a different session as the newest.
 */
const notAfter = (ts: string | null | undefined, nowMs: number): string | null => {
  const ms = ts ? Date.parse(ts) : NaN;
  return Number.isFinite(ms) ? new Date(Math.min(ms, nowMs)).toISOString() : null;
};

/**
 * May `who` send data in the name of `device` — a transcript piece, its `.claude` report, a folder link?
 * >>> RULE: a device token (`phd login`) speaks for its own device and no other; anyone else (a
 * person, an API key — also when it is PHD_TOKEN on several machines —, an MCP connection) only
 * for devices registered to the same person. Only a device token carries `deviceId`
 * (auth/authenticate.ts). A key with no person behind it (made on an open local dashboard) speaks
 * for the devices that have none. The open local dashboard's own page is the owner at their own
 * machine, so there is nobody else to keep out.
 */
export function speaksFor(who: Principal, device: Pick<Device, "id" | "userId">): boolean {
  if (who.kind === "local") return true;
  if (who.deviceId) return who.deviceId === device.id;
  return (device.userId ?? null) === (who.userId ?? null);
}

/** Why `speaksFor` said no, in words the person at that machine can act on. */
export function notYourDevice(who: Principal, device: Pick<Device, "name">): string {
  return who.deviceId
    ? `this sign-in belongs to another machine, not to "${device.name}" — run \`phd login\` on this machine to give it its own`
    : `the device "${device.name}" is registered to someone else — only its owner (or that machine itself) can send its sessions and files`;
}

/** How long a claim on a session id that has no row is kept (see `CLAUDE_CLAIMS`). */
export const CLAIM_DAYS = 30;

/** Who a session id with no row is held for. */
export interface ClaimDoc {
  /** `asked`: the first prompt of a session not synced yet · `forgotten`: a session removed from the dashboard */
  reason: "asked" | "forgotten";
  /** The person it is held for; absent = a removed session whose owner could not be told. */
  userId?: string | null;
  /** forgotten: the devices that had sent it and when each first did, as on its row (see `sendingDevices`) */
  deviceId?: string | null;
  devices?: string[];
  deviceSince?: Record<string, string>;
  lastUploadAt?: string;
  at: string;
  expiresAt: string;
}

/** What tells whose a session is — a session row, or a claim. */
type Holder = { userId?: string | null; deviceId?: string | null; devices?: string[]; deviceSince?: Record<string, string>; lastUploadAt?: string };

function claimDoc(reason: ClaimDoc["reason"], userId: string | null | undefined): ClaimDoc {
  const now = Date.now();
  return { reason, ...(userId !== undefined ? { userId } : {}), at: new Date(now).toISOString(), expiresAt: new Date(now + CLAIM_DAYS * 86_400_000).toISOString() };
}

/** The claim on a session id that has no row, unless it has expired. */
async function liveClaim(docs: DocStore, sessionId: string): Promise<ClaimDoc | null> {
  const c = await docs.get<ClaimDoc>(CLAUDE_CLAIMS, sessionId);
  if (!c || !(c.expiresAt > new Date().toISOString())) return null;
  return c.reason === "asked" || c.reason === "forgotten" ? c : null;
}

/**
 * device id → when that device first sent the session. `rowId`: the session's own id when `s` is
 * its row (a row from before `deviceSince` was kept is read from its stored pieces, each of which
 * records its device and the server time); null for a claim.
 * >>> A claim written before `deviceSince` was kept falls back to its `lastUploadAt`: on a claim
 * that time is frozen, so it cannot drift past a later registration the way a row's does.
 */
async function firstSent(s: Holder, rowId: string | null): Promise<Map<string, string>> {
  if (s.deviceSince && typeof s.deviceSince === "object") {
    return new Map(Object.entries(s.deviceSince).filter((e): e is [string, string] => typeof e[1] === "string"));
  }
  const out = new Map<string, string>();
  if (rowId) {
    for await (const p of partsOf(rowId)) {
      const had = p.deviceId ? out.get(p.deviceId) : undefined;
      if (p.deviceId && p.at && (!had || p.at < had)) out.set(p.deviceId, p.at);
    }
  } else if (s.lastUploadAt) {
    for (const id of [s.deviceId, ...(s.devices ?? [])]) if (id) out.set(id, s.lastUploadAt);
  }
  return out;
}

/**
 * The devices that sent a session and are still the SAME registration.
 * >>> A device id that was removed and then registered again — by anyone — was created after it
 * FIRST sent the session (`deviceSince`), so that registration did not send it. Without this,
 * "remove the old laptop, register its id from another account" made that account the owner of
 * every session the laptop sent. Compared with when the device first sent it, NOT with the
 * session's last upload: that moves on every sync from any other machine, and a re-registered id
 * then started to count as soon as the owner's desk synced the session once more.
 */
async function sendingDevices(s: Holder, rowId: string | null): Promise<Device[]> {
  const since = await firstSent(s, rowId);
  const out: Device[] = [];
  for (const id of new Set([s.deviceId, ...(s.devices ?? [])])) {
    const d = id ? await getDevice(id) : null;
    const at = id ? since.get(id) : undefined;
    if (d && at && d.createdAt <= at) out.push(d);
  }
  return out;
}

/**
 * The person a session belongs to: the owner of the device that first sent it (`userId` on its row).
 * A row from before that was recorded is resolved through the devices that sent it.
 * `undefined` = cannot be told any more (no device that sent it is still registered).
 */
async function sessionOwner(s: Holder, rowId: string | null): Promise<string | null | undefined> {
  if (s.userId !== undefined) return s.userId;
  const [d] = await sendingDevices(s, rowId);
  return d ? d.userId ?? null : undefined;
}

const REFUSED = {
  other: "this Claude Code session was started on another person's device — it can only be continued from that person's own devices; start a new session here instead",
  nobody: "this Claude Code session was synced before sign-in was switched on, from a device that is not yours — only the person who now owns that device, or a workspace owner, can continue it; start a new session here instead",
  gone: "this Claude Code session was synced before sign-in was switched on, and none of the devices that sent it is registered any more — only a workspace owner can take it on; start a new session here instead",
  unknown: "this Claude Code session was synced before owners were recorded, and none of the devices that sent it is registered any more — only a workspace owner can take it on; start a new session here instead",
  forgotten: "this Claude Code session was removed from the dashboard and belongs to another person — only their own devices can send it again; start a new session here instead",
  asked: "another person asked Claude in this session first — it can only be sent from that person's own devices; start a new session here instead",
  askedNobody: "Claude was asked in this session from a machine set up before sign-in was switched on — only such a machine, or a workspace owner, can send it; start a new session here instead",
} as const;

/**
 * May `who`, sending from `device`, write into a session that is already held — by its row, or by
 * a claim on an id that has none? → the person it is filed under from now on, or why not.
 *
 * >>> RULES, in order:
 *  - the session's owner's devices may (the normal "pull on the desktop, continue there");
 *  - an id held by a prompt from a caller with no person (a key made before sign-in): with sign-in
 *    on, only such a machine or a workspace owner may send it; on the open local dashboard, anyone;
 *  - a session whose owner cannot be told any more: only a workspace owner takes it on (anyone
 *    could otherwise register a removed device's id and continue its sessions);
 *  - a session synced with NO owner (open dashboard, userless key) is adopted by the person who
 *    now owns one of the devices that sent it — the owner switching to sign-in and running
 *    `phd login` on the same machine (a device with no owner can only be taken on by a workspace
 *    owner, lib/devices.ts) — or by a workspace owner, whose such sessions are (as are such
 *    devices). With sign-in off and none of its devices left, by anyone, as a session whose owner
 *    cannot be told;
 *  - anyone else: refused, in words that say why.
 */
async function continueAs(prior: Holder, rowId: string | null, reason: "row" | ClaimDoc["reason"], device: Device, who: Principal): Promise<{ userId: string | null } | { error: string }> {
  const mine = device.userId ?? null;
  const owner = await sessionOwner(prior, rowId);
  // The open local dashboard's own page is the owner at their own machine.
  if (who.kind === "local") return { userId: reason === "row" && owner !== undefined ? owner : mine };
  if (owner === mine) return { userId: mine };
  if (reason === "asked" && owner === null) return !authRequired() || isWorkspaceOwner(who) ? { userId: mine } : { error: REFUSED.askedNobody };
  if (owner === undefined) return !authRequired() || isWorkspaceOwner(who) ? { userId: mine } : { error: REFUSED.unknown };
  if (owner === null) {
    if (isWorkspaceOwner(who)) return { userId: mine };
    const senders = await sendingDevices(prior, rowId);
    if (senders.some((d) => d.userId === mine)) return { userId: mine };
    if (!senders.length) return !authRequired() ? { userId: mine } : { error: REFUSED.gone };
    return { error: REFUSED.nobody };
  }
  return { error: reason === "row" ? REFUSED.other : REFUSED[reason] };
}

/** The attachment ids a page of turns shows. */
function attachmentIdsOf(rows: Array<{ data: Record<string, unknown> }>): string[] {
  const out: string[] = [];
  for (const r of rows) {
    for (const url of (r.data.attachments as string[] | undefined) ?? []) {
      const id = url.slice(url.lastIndexOf("/") + 1);
      if (ATTACHMENT_ID.test(id)) out.push(id);
    }
  }
  return out;
}

/**
 * Add skills to the project's list of used skills. False when that failed.
 * >>> RULE: never throws. The transcript is what the device came to store; this list is an extra,
 * and a failure in it must not make the device send the piece again.
 */
async function rememberSkills(projectId: string, names: string[], at: string): Promise<boolean> {
  if (!names.length) return true;
  try {
    return await noteUsedSkills(projectId, names, at);
  } catch (e) {
    console.error("[claude sync] used skills:", e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * The skills of a session after this piece, which are noted for its project on the way.
 * >>> WHY some wait: a folder is often linked after the first conversation in it. That project's list then lacked
 * every skill that had been used before (#card1655). And after a failure the next piece tries again.
 */
async function skillsOf(was: SessionDoc | null, projectId: string | null, at: string, fresh: string[] = []): Promise<Pick<SessionDoc, "skillNames" | "skillsWaiting">> {
  const known = projectId && was?.projectId === projectId ? was.skillNames ?? [] : [];
  const waiting = [...new Set([...(was?.skillNames ?? []), ...(was?.skillsWaiting ?? []), ...fresh])].filter((n) => !known.includes(n)).slice(0, MAX_SESSION_SKILLS - known.length);
  const noted = waiting.length > 0 && projectId !== null && (await rememberSkills(projectId, waiting, at));
  const skillNames = noted ? [...known, ...waiting] : known, skillsWaiting = noted ? [] : waiting;
  return { ...(skillNames.length || was?.skillNames ? { skillNames } : {}), ...(skillsWaiting.length || was?.skillsWaiting ? { skillsWaiting } : {}) };
}

export async function applySync(input: SyncInput, who: Principal): Promise<SyncResult> {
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
  if (!speaksFor(who, device)) return { ok: false, status: 403, error: notYourDevice(who, device) };
  // The gate has said so already, except to a `phd` before 0.3.6 with an access key: it does not name the computer.
  if (device.offline) return { ok: false, status: pausedStatus("/api/claude/sync"), ...DEVICE_PAUSED };
  touchDevice(deviceId);

  const existing = await docs.get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  const hold = existing ? null : await liveClaim(docs, sessionId);
  let userId = device.userId ?? null;
  // >>> Checked before the offset, so another person cannot even move this session's sync point.
  if (existing || hold) {
    const access = existing ? await continueAs(existing, sessionId, "row", device, who) : await continueAs(hold!, null, hold!.reason, device, who);
    if ("error" in access) return { ok: false, status: 403, error: access.error };
    userId = access.userId;
  }
  const have = existing?.byteCount ?? 0;
  if (offset !== have) return { ok: false, status: 409, expectedOffset: have };
  if (have + bytes > MAX_SESSION_BYTES) {
    return { ok: false, status: 413, error: `this session has reached the dashboard's limit of ${MAX_SESSION_BYTES / 1048576} MB — nothing more of it is stored. Start a new Claude Code session to keep syncing` };
  }

  const now = new Date().toISOString();
  const event = input.event === "end" ? "end" : null;

  // Which project? What the device says (when that project exists), else what the session already
  // had, else whatever this folder resolves to.
  const store = await getStore();
  const cwd = cleanPath(input.cwd) ?? existing?.cwd ?? null;
  let projectId = existing?.projectId ?? null;
  if (typeof input.projectId === "string" && input.projectId && (await store.getProjectInfo(input.projectId))) projectId = input.projectId;
  if (!projectId && cwd) projectId = (await resolveProject({ cwd, deviceId }))?.project.id ?? null;

  if (!bytes) {
    // Nothing new to store — but "the session ended" (or a project that was linked since) is still news.
    if (existing && (event || projectId !== existing.projectId)) {
      await docs.patch(CLAUDE_SESSIONS, sessionId, { ...(event ? { status: "ended" } : {}), projectId, userId, lastUploadAt: now, ...(await skillsOf(existing, projectId, now)) });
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

  // Extend the list of shown images only when it was complete up to here; otherwise leave it out
  // and housekeeping reads this session's turns (and records the list itself).
  const known = !existing ? [] : existing.attachmentIdsAt === firstSeq && Array.isArray(existing.attachmentIds) ? existing.attachmentIds : null;
  const shown = known && [...new Set([...known, ...attachmentIdsOf(rows)])];
  const indexed = shown && shown.length <= MAX_INDEXED_ATTACHMENTS ? shown : null;

  // >>> Times come from the transcript, which is the sender's to write: one in the future would
  // keep a session at the top of every list — and be what `phd pull` picks when given no id.
  // So none is later than the server's clock (`notAfter` clamps it to now).
  const nowMs = Date.parse(now);
  const lastTs = notAfter(parsed.lastTs, nowMs);
  const prevTs = notAfter(existing?.lastActivityAt, nowMs);

  // When each device first sent this session (see `sendingDevices`). This device's entry starts now
  // if it has none, or if this is a newer registration of its id than the one that wrote the entry.
  const devices = [...new Set([...(existing?.devices ?? []), deviceId])].slice(-20);
  const since = existing ? await firstSent(existing, sessionId) : new Map<string, string>();
  const mineSince = since.get(deviceId);
  if (!mineSince || mineSince < device.createdAt) since.set(deviceId, now);
  const doc: SessionDoc = {
    projectId,
    userId,
    deviceId,
    deviceName: device.name,
    devices,
    deviceSince: Object.fromEntries(devices.filter((id) => since.has(id)).map((id) => [id, since.get(id)!])),
    cwd: cwd ?? parsed.cwd,
    gitBranch: str(input.gitBranch, 200) ?? parsed.gitBranch ?? existing?.gitBranch ?? null,
    ...titled(existing, parsed),
    model: str(input.model, 80) ?? parsed.model ?? existing?.model ?? null,
    startedAt: (existing ? notAfter(existing.startedAt, nowMs) : notAfter(parsed.firstTs, nowMs)) ?? now,
    lastActivityAt: lastTs && (!prevTs || lastTs > prevTs) ? lastTs : prevTs ?? now,
    status: event ? "ended" : "active",
    turnCount: firstSeq + rows.length,
    lineCount: (existing?.lineCount ?? 0) + parsed.lines,
    byteCount: have + bytes,
    parts: part + 1,
    lastUploadAt: now,
    ...(indexed ? { attachmentIds: indexed, attachmentIdsAt: firstSeq + rows.length } : {}),
    ...(await skillsOf(existing, projectId, now, parsed.skills)),
  };
  /*
    >>> RULE: a row that is there is changed, never written anew. A person can remove the session while its
    piece is being stored. It then came back with a copy that lacked its beginning (#card1566). Now the piece
    goes too, and the device hears what it hears after any removal: begin again.
  */
  if (!existing) await docs.set(CLAUDE_SESSIONS, sessionId, { ...doc });
  else if (!(await docs.patch(CLAUDE_SESSIONS, sessionId, { ...doc }))) {
    await getObjectStore().delete(key);
    await docs.delete(claudeParts(sessionId), pad(offset, 15));
    for (const r of rows) await docs.delete(claudeTurns(sessionId), r.id);
    return { ok: false, status: 409, expectedOffset: 0 };
  }
  publish({ area: "claude", action: event ? "end" : "sync", projectId, entityId: sessionId, by: device.name });
  if (rows.some((r) => (r.data.attachments as string[]).length)) publish({ area: "attachments", action: "create", projectId, entityId: null, by: device.name });
  return { ok: true, byteCount: doc.byteCount, turnCount: doc.turnCount, projectId, added: rows.length };
}

/**
 * The title after this piece. The name that a person gave in Claude Code goes before Claude's own title, and both before the first prompt.
 * >>> WHY the rank is stored: a conversation comes in pieces, and a later one can hold only Claude's title. It must not take the place of the
 * name. Of two with the same rank the newer one counts, but the first prompt stays the first.
 */
function titled(had: Pick<SessionDoc, "title" | "titleRank"> | null | undefined, now: { title: string | null; titleRank: number }): Pick<SessionDoc, "title" | "titleRank"> {
  const newer = now.title && (!had?.title || (now.titleRank > 0 && now.titleRank >= (had.titleRank ?? 0)));
  return newer ? { title: now.title, titleRank: now.titleRank } : { title: had?.title ?? null, titleRank: had?.titleRank ?? 0 };
}

export interface StoredTurn { seq: number; role: "user" | "assistant"; text: string; tools: string[]; ts: string | null; uuid: string | null; attachments: string[] }

/** Turns of a session in order, starting after `after` (a seq; -1 = from the beginning). */
export async function listTurns(sessionId: string, after = -1, limit = 200): Promise<StoredTurn[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  const rows = await (await getDocStore()).query<StoredTurn>(claudeTurns(sessionId), {
    where: [["seq", ">", after]], orderBy: ["seq", "asc"], limit: Math.min(Math.max(Math.floor(limit), 1), 1000),
  });
  return rows.map((r) => ({ seq: r.seq, role: r.role, text: r.text, tools: r.tools ?? [], ts: r.ts ?? null, uuid: r.uuid ?? null, attachments: r.attachments ?? [] }));
}

/** The newest `limit` turns, oldest first — what a "pick up where I left off" reader wants. */
export async function lastTurns(sessionId: string, limit = 20): Promise<StoredTurn[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  const rows = await (await getDocStore()).query<StoredTurn>(claudeTurns(sessionId), { orderBy: ["seq", "desc"], limit: Math.min(Math.max(Math.floor(limit), 1), 200) });
  return rows.reverse().map((r) => ({ seq: r.seq, role: r.role, text: r.text, tools: r.tools ?? [], ts: r.ts ?? null, uuid: r.uuid ?? null, attachments: r.attachments ?? [] }));
}

/** Stored pieces fetched per query — the list is walked a page at a time, never read whole. */
const PART_PAGE = 200;

interface PartDoc { key: string; offset: number; bytes?: number; deviceId?: string; at?: string }

/** A session's stored pieces in upload order. */
async function* partsOf(sessionId: string): AsyncGenerator<PartDoc> {
  const docs = await getDocStore();
  let after = -1;
  for (;;) {
    const page = await docs.query<PartDoc>(claudeParts(sessionId), { where: [["offset", ">", after]], orderBy: ["offset", "asc"], limit: PART_PAGE });
    for (const p of page) yield p;
    if (page.length < PART_PAGE) return;
    after = page[page.length - 1].offset;
  }
}

export interface TranscriptStream { bytes: number; stream: ReadableStream<Uint8Array> }

/**
 * The raw transcript exactly as the device sent it, one stored piece at a time. null = nothing stored.
 * >>> STREAMED, never joined: a long session with pasted screenshots runs to hundreds of MB, and
 * holding it (as a string, then re-encoded) took several copies of that in a 1 GiB instance.
 * >>> Exactly the `byteCount` bytes the session row has committed, in order. A piece whose upload
 * died half-way (claimed, never committed) is not part of the copy; a missing or out-of-place
 * piece ends the stream with an ERROR rather than a shorter body — `phd pull` writes what it gets
 * into ~/.claude, and a transcript with a hole in it would look whole there.
 */
export async function openTranscript(sessionId: string): Promise<TranscriptStream | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const s = await (await getDocStore()).get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  const total = s?.byteCount ?? 0;
  if (!total) return null;
  const parts = partsOf(sessionId);
  const objects = getObjectStore();
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (sent >= total) { controller.close(); return; }
        const next = await parts.next();
        if (next.done) throw new Error(`the stored copy of session ${sessionId} ends at byte ${sent} of ${total}`);
        const buf = await objects.get(next.value.key);
        if (next.value.offset !== sent || !buf || sent + buf.length > total) {
          throw new Error(`the stored piece at byte ${next.value.offset} of session ${sessionId} is ${buf ? "out of place" : "missing"} — the copy cannot be sent whole`);
        }
        sent += buf.length;
        controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
      } catch (e) {
        controller.error(e);
        await parts.return(undefined);
      }
    },
    async cancel() { await parts.return(undefined); },
  });
  return { bytes: total, stream };
}

/** The whole raw transcript as one string — for tests and small reads; the route streams `openTranscript`. */
export async function rawTranscript(sessionId: string): Promise<string | null> {
  const t = await openTranscript(sessionId);
  return t ? new Response(t.stream).text() : null;
}

/**
 * Why `who` may NOT remove session row `s` from the dashboard — null when they may.
 * >>> RULE: only its owner, or a workspace owner. Removing a session drops the record of whose it
 * is, so "remove another person's session, then send the same id from your own device" was a way
 * to take it over — and their other machines would `phd pull` what you wrote under it.
 */
async function forgetRefusal(who: Principal, sessionId: string, s: SessionDoc): Promise<string | null> {
  if (who.kind === "local" || isWorkspaceOwner(who)) return null;
  const owner = await sessionOwner(s, sessionId);
  if (owner && owner === who.userId) return null;
  return "only the person whose devices sent this session, or a workspace owner, can remove it from the dashboard";
}

/**
 * `DELETE /api/claude/sessions/{id}`: remove a session for `who`, if they may.
 * >>> ONE read decides both "is there such a session" and "may they": checked and removed against
 * the same row. An id with no row is answered `missing` and NOTHING is touched — its first piece
 * may be being stored right now (the id is in the project log from the first prompt), and deleting
 * that piece left the owner a session whose stored copy could never be read again.
 */
export async function removeSession(sessionId: string, who: Principal): Promise<"removed" | "missing" | { refused: string }> {
  if (!SESSION_ID.test(sessionId)) return "missing";
  const s = await (await getDocStore()).get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  if (!s) return "missing";
  const refused = await forgetRefusal(who, sessionId, s);
  if (refused) return { refused };
  return (await dropSession(sessionId, s)) ? "removed" : "missing";
}

/**
 * Hold a session id for the person asking Claude in it, until its first piece arrives. Called by
 * /api/agent/prompt BEFORE the prompt — and with it the session id — goes into the project log,
 * which every reader sees.
 * >>> WHY: Claude Code sends a session when a turn ends, minutes after the prompt. Without this a
 * member who read the id in the log could create the session from their own device first, and
 * the owner's machine would then be refused its own session. `create`: the first prompt wins,
 * and anyone naming the same id later changes nothing.
 */
const gc = globalThis as unknown as { __phdSessionClaims?: Set<string> };
export async function claimSession(sessionId: string, who: Principal): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  const seen = (gc.__phdSessionClaims ??= new Set<string>());
  if (seen.has(sessionId)) return;   // one write per session per instance, not one per prompt
  await (await getDocStore()).create(CLAUDE_CLAIMS, sessionId, { ...claimDoc("asked", who.userId ?? null) });
  if (seen.size >= 5000) seen.clear();
  seen.add(sessionId);
}

/** Remove expired claims (housekeeping). */
export async function sweepClaims(): Promise<number> {
  return (await getDocStore()).deleteWhere(CLAUDE_CLAIMS, { where: [["expiresAt", "<", new Date().toISOString()]] });
}

/**
 * Drop the synced copy of a session: turns, parts, raw bytes and the row. Attachments stay (they are listed under Files).
 * >>> The id stays held for the session's owner for CLAIM_DAYS (`CLAUDE_CLAIMS`), written FIRST:
 * their own devices may send it again, nobody else may re-create it under that id.
 * >>> No permission check here — `removeSession` is the one for a request. An id with no row
 * returns false and deletes nothing.
 */
export async function forgetSession(sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false;
  const s = await (await getDocStore()).get<SessionDoc>(CLAUDE_SESSIONS, sessionId);
  return s ? dropSession(sessionId, s) : false;
}

/** `forgetSession` for row `s`, already read. Nothing is deleted for an id without a row (see `removeSession`). */
async function dropSession(sessionId: string, s: SessionDoc): Promise<boolean> {
  const docs = await getDocStore();
  await docs.set(CLAUDE_CLAIMS, sessionId, {
    ...claimDoc("forgotten", await sessionOwner(s, sessionId)),
    deviceId: s.deviceId ?? null, devices: s.devices ?? [], lastUploadAt: s.lastUploadAt ?? null,
    deviceSince: Object.fromEntries(await firstSent(s, sessionId)),   // read before the pieces it may come from are deleted
  });
  const objects = getObjectStore();
  // Every piece, page by page — a cap here left the bytes of a long session in the bucket for good.
  for await (const p of partsOf(sessionId)) await objects.delete(p.key).catch(() => {});
  await docs.deleteWhere(claudeParts(sessionId));
  await docs.deleteWhere(claudeTurns(sessionId));
  await docs.delete(CLAUDE_SESSIONS, sessionId);
  publish({ area: "claude", action: "delete", projectId: s.projectId, entityId: sessionId, by: null });
  return true;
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
    const content = kind === "memory" && typeof f.content === "string" ? storable(f.content, FILE_CAP) : null;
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
