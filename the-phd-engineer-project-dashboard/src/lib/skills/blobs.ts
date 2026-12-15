import "server-only";
import { createHash } from "node:crypto";
import { getObjectStore } from "../store";
import {
  canonicalManifest, EMPTY_SHA256, parseManifest, skillBlobKey, skillError, skillManifestKey,
  type SkillFile, type SkillManifest,
} from "./contract";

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

/** Is this file's content already in the bucket, at the size the list says? */
export async function hasBlob(file: Pick<SkillFile, "sha256" | "size">): Promise<boolean> {
  if (file.size === 0 && file.sha256 === EMPTY_SHA256) return true;
  const st = await getObjectStore().stat(skillBlobKey(file.sha256));
  return st !== null && st.size === file.size;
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

/** Store a version's file list (skipped when it is already there) and resolve its digest. */
export async function putManifest(name: string, files: readonly SkillFile[]): Promise<string> {
  const text = canonicalManifest(name, files);
  const digest = sha256Hex(text);
  const store = getObjectStore();
  const key = skillManifestKey(digest);
  if (!(await store.stat(key))) await store.put(key, text, "application/json");
  return digest;
}

export async function loadManifest(digest: string): Promise<SkillManifest> {
  const bytes = await getObjectStore().get(skillManifestKey(digest));
  if (!bytes) throw skillError("no_version");
  return parseManifest(bytes.toString("utf8"));
}
