import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getObjectStore } from "../store";
import type { ObjectStore } from "../store/types";
import {
  canonicalManifest, EMPTY_SHA256, parseManifest, skillBlobKey, skillError, skillManifestKey,
  type SkillFile, type SkillManifest,
} from "./contract";
import { eachLimit } from "./pool";

/**
 * The bucket side of the skills library: file bytes by their SHA-256, and one file list per version.
 *
 * >>> WHY content-addressed: a file is stored ONCE under the hash of its bytes
 * (`skills/blobs/<2 hex>/<sha256>`). A new version of a large skill uploads only the files that
 * changed, two skills that share a file share its bytes, and a blob can never be changed after
 * the fact — a different content is a different key. A version is then just a small list
 * (`skills/manifests/<digest>.json`) of path → hash.
 *
 * >>> RULE: the empty file is never stored. Every empty file has the same hash (`EMPTY_SHA256`);
 * it is answered from memory, so no client ever has to upload zero bytes.
 */

export const sha256Hex = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/**
 * How young an object must be for a writer to lean on it without saying so.
 *
 * >>> WHY this exists: bytes are stored once and reused, and the daily sweep (gc.ts) removes what
 * no version names any more. Between "this file is already in the bucket, do not send it" and the
 * version row that names it, the file is needed and nothing says so yet. So whoever decides to
 * reuse an object first makes it young (`touch`), and the sweep removes only what is OLD at the
 * very moment of removing (`deleteIfOlder`). The numbers, with room to spare:
 *   - a writer leans on an object at most REUSE_FRESH_MS (12 h) old;
 *   - it names it in a row within one request (the deploy caps a request at 1 h);
 *   - a sweep reads the rows and then deletes within SWEEP_MAX_MS (1 h, gc.ts);
 *   - the sweep removes only what has not changed for SWEEP_GRACE_MS (24 h, gc.ts).
 * A row the sweep did not see was written after it read the rows, so the object it names was at
 * most 12 h + 1 h old then, and is at most 14 h old when the sweep's last delete runs — never 24.
 */
export const REUSE_FRESH_MS = 12 * 3_600_000;

/**
 * Is `key` in the bucket at `size` bytes, and safe to NAME in a new record? An object older than
 * REUSE_FRESH_MS is touched first; if it went in that instant (the sweep had it), the answer is no
 * and the caller stores the bytes again. The store is a parameter so a test can stand in between.
 */
export async function claimObject(store: Pick<ObjectStore, "stat" | "touch">, key: string, size: number): Promise<boolean> {
  const st = await store.stat(key);
  if (!st || st.size !== size) return false;
  // A date that cannot be read is not "young": NaN fails the comparison, and the object is touched.
  if (Date.now() - Date.parse(st.updatedAt) < REUSE_FRESH_MS) return true;
  return store.touch(key);
}

/**
 * Is this file's content already in the bucket, at the size the list says — so that it need not
 * be stored again?
 * >>> RULE: every caller of this is about to REUSE the bytes (skip an upload, skip a write, name
 * them in a version), so a yes is also a claim: an old blob is made young before the answer
 * (`claimObject`). Never answer "it is there" from a bare `stat` on a path that writes.
 */
export async function hasBlob(file: Pick<SkillFile, "sha256" | "size">): Promise<boolean> {
  if (file.size === 0 && file.sha256 === EMPTY_SHA256) return true;
  return claimObject(getObjectStore(), skillBlobKey(file.sha256), file.size);
}

/** Bucket look-ups in flight at once while a file list is checked. */
export const CHECKS_AT_ONCE = 16;

/**
 * Which of these files are NOT in the bucket yet — each content once, in the order given.
 *
 * >>> WHY this exists: a skill can hold thousands of files and every check is a round trip to the
 * bucket. One at a time, starting an upload, committing it and creating the version each took
 * minutes for a large skill on Cloud Storage. A small fixed number in flight keeps the same answer
 * and takes a fraction of the time.
 *
 * >>> RULE: every file that is NOT in the answer has been claimed (`claimObject`), exactly as a yes
 * from `hasBlob`. The empty file is never looked up. If any look-up fails, this throws: a caller
 * must never read "could not check" as "it is there".
 */
export async function missingBlobs<T extends Pick<SkillFile, "sha256" | "size">>(
  files: readonly T[], store: Pick<ObjectStore, "stat" | "touch"> = getObjectStore(),
): Promise<T[]> {
  const unique: T[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (f.size === 0 && f.sha256 === EMPTY_SHA256) continue;
    // The size is part of the question (`claimObject` compares it), so it is part of what makes two entries the same.
    const id = `${f.sha256}:${f.size}`;
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(f);
  }
  const there = new Array<boolean>(unique.length).fill(false);
  await eachLimit(unique.map((_, i) => i), CHECKS_AT_ONCE, async (i) => {
    there[i] = await claimObject(store, skillBlobKey(unique[i].sha256), unique[i].size);
  });
  return unique.filter((_, i) => !there[i]);
}

/**
 * A blob's bytes, whole. For files known to be small (SKILL.md, text to scan or show) — the caller
 * checks the size first; anything large goes through `openRead` / `getRange`.
 */
export async function readBlob(file: Pick<SkillFile, "sha256" | "size">): Promise<Buffer> {
  if (file.size === 0) return Buffer.alloc(0);
  const bytes = await getObjectStore().get(skillBlobKey(file.sha256));
  if (!bytes) throw skillError("no_version", "A file of this skill is missing from storage. Upload the skill again.");
  return bytes;
}

/** The digest that names a version: the SHA-256 of its canonical file list. */
export const manifestDigest = (name: string, files: readonly SkillFile[]): string => sha256Hex(canonicalManifest(name, files));

/**
 * Store a version's file list and resolve its digest. Skipped only when the list is already there
 * AND young: an old one is written again (it is small), because a version row is about to name
 * it and the sweep may be looking at it — the same reasoning as `REUSE_FRESH_MS` above. A new
 * write always wins against the sweep's `deleteIfOlder`.
 */
export async function putManifest(name: string, files: readonly SkillFile[]): Promise<string> {
  const text = canonicalManifest(name, files);
  const digest = sha256Hex(text);
  const store = getObjectStore();
  const key = skillManifestKey(digest);
  const st = await store.stat(key);
  if (!st || !(Date.now() - Date.parse(st.updatedAt) < REUSE_FRESH_MS)) await putFileList(key, text);
  return digest;
}

export async function loadManifest(digest: string): Promise<SkillManifest> {
  const bytes = await getObjectStore().get(skillManifestKey(digest));
  if (!bytes) throw skillError("no_version");
  return parseManifest(bytes.toString("utf8"));
}

// A list of paths can itself exceed a single storage write. Compose it in
// order, using private temporary keys. No partial manifest is ever published.
export async function putFileList(key: string, text: string) {
  const store = getObjectStore();
  const block = 8_000_000;
  const data = Buffer.from(text);
  if (data.length <= block) return store.put(key, data, "application/json");
  const prefix = "skills/staging/" + randomBytes(18).toString("base64url") + "/metadata-";
  const keys: string[] = [];
  try {
    for (let offset = 0; offset < data.length; offset += block) {
      const part = prefix + keys.length;
      await store.put(part, data.subarray(offset, offset + block), "application/octet-stream");
      keys.push(part);
    }
    await store.compose(keys, key, "application/json");
  } finally {
    await eachLimit(keys, 8, async (part) => { await store.delete(part).catch(() => {}); });
  }
}
