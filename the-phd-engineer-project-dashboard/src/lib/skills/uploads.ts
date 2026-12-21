import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { loadConfig } from "../config";
import { OCTET } from "../contentType";
import { getDocStore, getObjectStore } from "../store";
import { SKILL_UPLOADS } from "../store/collections";
import { hasBlob, manifestDigest, missingBlobs, putFileList } from "./blobs";
import {
  checkManifestFiles, partsOf, SKILL_LIMITS, skillBlobKey, SkillError, skillError, skillStagingKey, skillStagingListKey,
  skillStagingPrefix, type SkillCommitResult, type SkillFile, type SkillUploadStart, type SkillUploadTarget,
} from "./contract";
import { eachLimit } from "./pool";
import { checkRoom, finalizeVersion, requireName, unchangedSkill, type Who } from "./service";

/**
 * The upload session: how a skill of any size gets in (design §3.1).
 *
 *   start   the client sends the file LIST (path, size, SHA-256). The server answers with the
 *           files the bucket does not have yet — an update of a 2 GB skill sends only what changed.
 *   send    each missing file goes to a private staging area, in parts of 8 MB through the app,
 *           or (large files, when the bucket can sign) straight to the bucket.
 *   commit  the server reads every staged file back, checks its size and SHA-256 itself, and only
 *           then files it under its hash and creates the version.
 *
 * >>> RULE: nothing a client says about a file is trusted. The hash the client declared is where
 * the file will live (`skills/blobs/<sha256>`), and other skills that list the same hash share
 * those bytes — so a file is filed under a hash only after THIS server has hashed it.
 *
 * >>> RULE: a session belongs to the caller that started it. Anyone else gets "no such upload",
 * the same answer as for an id that does not exist.
 */

interface UploadRow {
  id: string;
  /** who started it: `u:<user id>` or `t:<token id>` */
  owner: string;
  name: string;
  note: string;
  digest: string;
  files: number;
  pages?: number;
  bytes: number;
  createdAt: string;
  /** enforced on every use */
  expiresAt: string;
  /** Firestore TTL — a backstop only, set later than `expiresAt` so housekeeping sees the row first */
  expireAt: string;
}

const TTL_BACKSTOP_MS = 7 * 86_400_000;

/** A checked, sorted file list — or the SkillError that says what is wrong with it. */
export function requireFiles(input: unknown): { files: SkillFile[]; bytes: number } {
  const max = loadConfig().skills.maxBytes;
  const check = checkManifestFiles(input, max);
  if (!check.ok) throw skillError(check.code, check.message, check.path === undefined ? undefined : { path: check.path });
  return { files: check.files, bytes: check.bytes };
}

async function checkSlots(owner: string, now: number): Promise<void> {
  const docs = await getDocStore();
  const mine = await docs.query<UploadRow>(SKILL_UPLOADS, { where: [["owner", "==", owner]], limit: 200 });
  if (mine.filter((r) => Date.parse(r.expiresAt) > now).length >= SKILL_LIMITS.uploadsPerCaller) throw skillError("rate_limited");

}

/**
 * Very large folders need several requests just to describe their paths. Keep
 * these pages in private storage, so another Cloud Run instance can continue.
 * No page can publish by itself. The usual checks run on the combined list.
 */
export async function announceUpload(raw: Record<string, unknown>, owner: string) {
  if (!raw || raw.page === undefined) return startUpload(raw, owner);
  const name = requireName(raw.name);
  const page = raw.page;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0 ||
      typeof raw.more !== "boolean" || !Array.isArray(raw.files) || !raw.files.length ||
      raw.files.length > SKILL_LIMITS.manifestPageFiles) throw skillError("bad_request");
  const docs = await getDocStore();
  const now = Date.now();
  let row: UploadRow;
  if (page === 0) {
    if (!raw.more || raw.manifestId !== undefined) throw skillError("bad_request");
    await checkSlots(owner, now);
    row = {
      id: randomBytes(18).toString("base64url"), owner, name, note: "", digest: "", pages: 0, files: 0, bytes: 0,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + SKILL_LIMITS.uploadMinutes * 60_000).toISOString(),
      expireAt: new Date(now + TTL_BACKSTOP_MS).toISOString(),
    };
  } else {
    if (typeof raw.manifestId !== "string") throw skillError("bad_request");
    row = await openSession(raw.manifestId, owner);
    if (row.pages !== page || row.name !== name) throw skillError("bad_request", "Choose the folder again. Its file list arrived out of order.");
  }
  const store = getObjectStore();
  const prefix = skillStagingPrefix(row.id) + "list-";
  if (raw.more) {
    const chunk = JSON.stringify(raw.files);
    await store.put(prefix + page, chunk, "application/json");
    await docs.set(SKILL_UPLOADS, row.id, { ...row, pages: page + 1 });
    return { manifestId: row.id };
  }
  try {
    const files: unknown[] = [];
    for (let i = 0; i < page; i++) {
      const data = await store.get(prefix + i);
      if (!data) throw skillError("no_upload");
      for (const f of JSON.parse(data.toString("utf8"))) files.push(f);
    }
    files.push(...raw.files);
    await closeSession(row.id);
    return await startUpload({ name, note: raw.note, files }, owner);
  } catch (e) {
    await closeSession(row.id).catch(() => {});
    throw e;
  }
}

export async function startUpload(body: unknown, owner: string): Promise<SkillUploadStart> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw skillError("bad_request");
  const raw = body as Record<string, unknown>;
  const name = requireName(raw.name);
  if (raw.note !== undefined && typeof raw.note !== "string") throw skillError("bad_request", "note is a short line of text.");
  const { files, bytes } = requireFiles(raw.files);

  // One hash, one size. Two entries that claim the same hash with different sizes cannot both be true.
  const sizes = new Map<string, number>();
  for (const f of files) {
    const known = sizes.get(f.sha256);
    if (known !== undefined && known !== f.size) throw skillError("bad_manifest", "Two files have the same SHA-256 but different sizes.", { path: f.path });
    sizes.set(f.sha256, f.size);
  }

  const digest = manifestDigest(name, files);
  const same = await unchangedSkill(name, digest);
  if (same) return { unchanged: true, skill: same };
  await checkRoom(name, bytes);

  const docs = await getDocStore();
  const now = Date.now();
  await checkSlots(owner, now);
  const uploadId = randomBytes(18).toString("base64url");
  const store = getObjectStore();
  // What the client has to send: each content once, in the order of its list (`missingBlobs` keeps
  // that order whatever order the bucket answers in).
  const lacking = await missingBlobs([...sizes].filter(([, size]) => size > 0).map(([sha256, size]) => ({ sha256, size })));
  const missing: SkillUploadTarget[] = [];
  for (const { sha256, size } of lacking) {
    const target: SkillUploadTarget = { sha256, size };
    if (size > SKILL_LIMITS.partBytes) {
      // Straight to the bucket when it can sign; otherwise (local disk, an emulator) in parts through the app.
      const signed = await store
        .signedPutUrl(skillStagingKey(uploadId, sha256), { size, contentType: OCTET, expiresSec: SKILL_LIMITS.signedPutSeconds })
        .catch(() => null);
      if (signed) { target.url = signed.url; target.headers = signed.headers; }
    }
    missing.push(target);
  }

  const expiresAt = new Date(now + SKILL_LIMITS.uploadMinutes * 60_000).toISOString();
  await putFileList(skillStagingListKey(uploadId), JSON.stringify(files));
  const row: UploadRow = {
    id: uploadId, owner, name, note: (raw.note as string | undefined) ?? "", digest, files: files.length, bytes,
    createdAt: new Date(now).toISOString(), expiresAt, expireAt: new Date(now + TTL_BACKSTOP_MS).toISOString(),
  };
  await docs.set(SKILL_UPLOADS, uploadId, { ...row });
  return { unchanged: false, uploadId, digest, expiresAt, partBytes: SKILL_LIMITS.partBytes, missing };
}

async function openSession(uploadId: string, owner: string): Promise<UploadRow> {
  skillStagingPrefix(uploadId);   // refuses an id of the wrong shape before it reaches the database
  const row = await (await getDocStore()).get<UploadRow>(SKILL_UPLOADS, uploadId);
  if (!row || row.owner !== owner) throw skillError("no_upload");
  const remaining = Date.parse(row.expiresAt) - Date.now();
  if (remaining <= 0) throw skillError("expired");
  // Give a transfer making steady progress a fresh idle window.
  if (remaining < SKILL_LIMITS.uploadMinutes * 30_000) {
    row.expiresAt = new Date(Date.now() + SKILL_LIMITS.uploadMinutes * 60_000).toISOString();
    row.expireAt = new Date(Date.now() + TTL_BACKSTOP_MS).toISOString();
    await (await getDocStore()).set(SKILL_UPLOADS, uploadId, { ...row });
  }
  return row;
}

async function sessionFiles(uploadId: string): Promise<SkillFile[]> {
  const bytes = await getObjectStore().get(skillStagingListKey(uploadId));
  if (!bytes) throw skillError("no_upload");
  return JSON.parse(bytes.toString("utf8")) as SkillFile[];
}

// Parts of the same upload share an immutable list. Cache just the last
// index per instance to avoid reading and parsing the entire folder for
// every file. Authorization and expiry are still checked on every request.
let cachedIndex: { id: string; files: Promise<Map<string, SkillFile>> } | undefined;
function sessionIndex(id: string) {
  if (cachedIndex?.id === id) return cachedIndex.files;
  const files = sessionFiles(id).then((list) => new Map(list.map((f) => [f.sha256, f] as const)));
  cachedIndex = { id, files };
  void files.catch(() => { if (cachedIndex?.files === files) cachedIndex = undefined; });
  return files;
}

const sha256Of = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/**
 * One file, or one part of one, through the app.
 * A file of up to 8 MB is one request and is checked against its hash on arrival; a larger one is
 * sent in parts (`?part=1…N`), each exactly 8 MB except the last, and checked at commit.
 */
export async function putPart(uploadId: string, owner: string, sha256: string, partRaw: string | null, data: Buffer): Promise<{ sha256: string; part: number; parts: number; already: boolean }> {
  await openSession(uploadId, owner);
  const file = (await sessionIndex(uploadId)).get(sha256);
  if (!file || file.size === 0) throw skillError("bad_request", "That file is not part of this upload.");
  const parts = partsOf(file.size);
  const part = partRaw === null || partRaw === "" ? 1 : Number(partRaw);
  if (!Number.isInteger(part) || part < 1 || part > parts) {
    throw skillError("bad_request", parts === 1 ? "This file is sent whole, in one request." : `This file is sent in ${parts} parts: part is a number from 1 to ${parts}.`);
  }
  if (await hasBlob(file)) return { sha256, part, parts, already: true };
  const want = part < parts ? SKILL_LIMITS.partBytes : file.size - (parts - 1) * SKILL_LIMITS.partBytes;
  if (data.length !== want) {
    throw skillError("bad_request", `${parts === 1 ? "This file" : `Part ${part} of this file`} is ${want} bytes, but ${data.length} arrived.`);
  }
  if (parts === 1 && sha256Of(data) !== sha256) {
    throw skillError("sha_mismatch", `The bytes sent for ${file.path} do not match its SHA-256. Send that file again.`, { path: file.path });
  }
  await getObjectStore().put(skillStagingKey(uploadId, sha256, parts > 1 ? part : undefined), data, OCTET);
  return { sha256, part, parts, already: false };
}

/**
 * Move one staged file to where it lives — after hashing it here.
 * Answers false when the file has not (all) arrived.
 *
 * >>> WHY the copy to a second key before hashing: a file sent straight to the bucket is written
 * with a signed URL that stays valid for half an hour. Hashing the staged object and then copying
 * it would leave a moment in which the uploader could replace it — and file other bytes under
 * someone else's hash. So the bytes are first copied (or joined) to a key no signed URL and no
 * route can write, THAT copy is hashed, and that copy is what is filed.
 */
async function promote(uploadId: string, file: SkillFile): Promise<boolean> {
  const store = getObjectStore();
  const staged = skillStagingKey(uploadId, file.sha256);
  const checked = `${staged}.ok`;
  const parts = partsOf(file.size);

  if (await store.stat(staged)) {
    await store.copy(staged, checked);
  } else if (parts > 1) {
    const keys: string[] = [];
    for (let part = 1; part <= parts; part++) {
      const key = skillStagingKey(uploadId, file.sha256, part);
      if (!(await store.stat(key))) return false;
      keys.push(key);
    }
    await store.compose(keys, checked, OCTET);
  } else {
    return false;
  }

  const stream = await store.openRead(checked);
  if (!stream) return hasBlob(file);   // a second commit of the same session got there first
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) { hash.update(chunk); size += chunk.length; }
  if (size !== file.size || hash.digest("hex") !== file.sha256) {
    await store.delete(checked);
    await store.delete(staged);
    throw skillError("sha_mismatch", `The bytes sent for ${file.path} do not match its size and SHA-256. Send that file again.`, { path: file.path });
  }
  await store.copy(checked, skillBlobKey(file.sha256));
  await store.delete(checked);
  await store.delete(staged);
  return true;
}

async function closeSession(uploadId: string): Promise<void> {
  const store = getObjectStore();
  if (cachedIndex?.id === uploadId) cachedIndex = undefined;
  const prefix = skillStagingPrefix(uploadId);
  for (;;) {
    const page = await store.list(prefix, 1000);
    if (!page.length) break;
    await eachLimit(page, 12, async (o) => { await store.delete(o.key); });
  }
  await (await getDocStore()).delete(SKILL_UPLOADS, uploadId);
}

/** Staged files checked and moved into the library at once (each one is read whole). */
const PROMOTES_AT_ONCE = 4;

/**
 * Check everything that was sent and create the version.
 * 409 `incomplete` (with the list) leaves the session open: send those files, commit again.
 * Safe to call twice — files already in place are found present.
 */
export async function commitUpload(uploadId: string, owner: string, who: Who): Promise<SkillCommitResult> {
  const row = await openSession(uploadId, owner);
  const files = await sessionFiles(uploadId);
  // What is not in the library yet is moved in from staging, a few files at a time: each move reads
  // the whole file to check it against its hash, so fewer run at once than plain look-ups do.
  const lacking = await missingBlobs(files.filter((f) => f.size > 0));
  const arrived = new Array<boolean>(lacking.length).fill(false);
  await eachLimit(lacking.map((_, i) => i), PROMOTES_AT_ONCE, async (i) => { arrived[i] = await promote(uploadId, lacking[i]); });
  const missing = lacking.filter((_, i) => !arrived[i]).map((f) => ({ sha256: f.sha256, size: f.size }));
  if (missing.length) {
    throw skillError("incomplete", `${missing.length} file${missing.length === 1 ? " has" : "s have"} not arrived yet. Send ${missing.length === 1 ? "it" : "them"}, then commit again.`, { missing: missing.slice(0, 500) });
  }

  let result: SkillCommitResult;
  try {
    result = await finalizeVersion({ name: row.name, files, note: row.note, who });
  } catch (e) {
    // A refusal that sending more bytes cannot fix (SKILL.md breaks a rule, the library is full):
    // the session is over. Anything else (a network error) leaves it open for another commit.
    if (e instanceof SkillError) await closeSession(uploadId).catch(() => {});
    throw e;
  }
  await closeSession(uploadId).catch(() => {});
  return result;
}

/** Give up: the staged files and the session are removed. Works on an expired session too. */
export async function cancelUpload(uploadId: string, owner: string): Promise<void> {
  skillStagingPrefix(uploadId);
  const row = await (await getDocStore()).get<UploadRow>(SKILL_UPLOADS, uploadId);
  if (!row || row.owner !== owner) throw skillError("no_upload");
  await closeSession(uploadId);
}

/**
 * Housekeeping: remove every session past its hour, with what it staged. Returns how many were
 * removed. A session that could not be closed is not counted and stays for the next run; why goes
 * into `failed` (never the session's id — the id is what lets its owner write to it).
 */
export async function sweepUploads(now: number = Date.now(), failed: string[] = []): Promise<number> {
  const rows = await (await getDocStore()).query<UploadRow>(SKILL_UPLOADS, { limit: 500 });
  let n = 0;
  for (const r of rows) {
    if (Date.parse(r.expiresAt) > now) continue;
    try {
      await closeSession(r.id);
      n++;
    } catch (e) {
      failed.push(`an upload session could not be closed: ${(e as Error).message}`);
    }
  }
  return n;
}
