import "server-only";
import { createHash } from "node:crypto";
import { OCTET } from "../contentType";
import { getObjectStore } from "../store";
import { hasBlob, manifestDigest } from "./blobs";
import { checkSkillMd, parseFrontMatter } from "./content";
import {
  checkSkillPath, ingestSkip, isTextPath, SKILL_LIMITS, skillBlobKey, skillError, skillPathKey, wrapperFolder,
  type SkillCommitResult, type SkillFile,
} from "./contract";
import { checkNote, checkRoom, finalizeVersion, newestFiles, requireName, unchangedSkill, type Who } from "./service";
import { requireFiles } from "./uploads";
import { listZip, readZipEntry, ZipError, type ZipEntry } from "./zip";
import { inflateRaw } from "./zipNode";

/**
 * The two small ways in: a .zip in one request (design §3.2) and text from Claude (§3.3).
 * Both hash the bytes HERE, store what the bucket lacks, and end in `finalizeVersion` — so they
 * are held to exactly the rules an upload session is.
 */

const sha256Of = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function storeBlob(sha256: string, data: Uint8Array): Promise<void> {
  if (data.length === 0 || (await hasBlob({ sha256, size: data.length }))) return;
  await getObjectStore().put(skillBlobKey(sha256), data, OCTET);
}

/**
 * A skill as one .zip (≤ 32 MB, ≤ 256 MB unpacked).
 * >>> WHY two passes over the archive: the first unpacks each file only to hash it and checks the
 * whole list (names, limits, SKILL.md, room in the library); the second stores what is missing.
 * A .zip that will be refused therefore leaves nothing behind in the bucket.
 */
export async function importZip(input: { bytes: Buffer; name?: string | null; note?: string; who: Who }): Promise<SkillCommitResult> {
  checkNote(input.note);
  const { bytes, who } = input;
  if (bytes.length === 0) throw skillError("bad_zip", "The request has no body. Send the .zip as the request body.");
  if (bytes.length > SKILL_LIMITS.zipBytes) throw skillError("too_large", "A .zip can be at most 32 MB here. Use the folder upload or `phd skills push` for a larger skill.");

  let entries: ZipEntry[];
  try { entries = listZip(bytes, { maxEntries: SKILL_LIMITS.zipEntries }); } catch (e) {
    throw skillError("bad_zip", e instanceof ZipError ? e.message : undefined);
  }
  const skipped: string[] = [];
  const kept = entries.filter((e) => {
    if (ingestSkip(e.name) === null) return true;
    skipped.push(e.name);
    return false;
  });
  if (kept.reduce((n, e) => n + e.size, 0) > SKILL_LIMITS.zipInflatedBytes) {
    throw skillError("too_large", "This .zip unpacks to more than 256 MB. Use the folder upload or `phd skills push` for a skill this large.");
  }
  // One top folder that holds everything (how most tools zip a folder) is dropped.
  const wrapper = wrapperFolder(kept.map((e) => e.name));
  const strip = wrapper ? wrapper.length + 1 : 0;

  const unpack = (e: ZipEntry): Uint8Array => {
    try { return readZipEntry(bytes, e, inflateRaw); } catch (err) {
      throw skillError("bad_zip", err instanceof ZipError ? err.message : `${e.name} could not be unpacked.`);
    }
  };

  // Pass 1: hash everything, keep only SKILL.md.
  const list: SkillFile[] = [];
  const bySha = new Map<string, ZipEntry>();
  let skillMd: Uint8Array | null = null;
  for (const e of kept) {
    const path = e.name.slice(strip);
    const data = unpack(e);
    const sha256 = sha256Of(data);
    list.push({ path, size: data.length, sha256 });
    bySha.set(sha256, e);
    if (path === "SKILL.md") skillMd = Buffer.from(data);
  }
  if (!skillMd) throw skillError("bad_manifest", "The .zip has no SKILL.md at its top level (or inside its one top folder).");

  let name = input.name;
  if (!name) {
    const fm = parseFrontMatter(Buffer.from(skillMd).toString("utf8"));
    const declared = "error" in fm ? undefined : fm.fields.name;
    if (typeof declared !== "string" || !declared) throw skillError("bad_name", "Give the skill's name with ?name=, or set `name:` in the front matter of SKILL.md.");
    name = declared;
  }
  const skill = requireName(name);
  const { files, bytes: total } = requireFiles(list);
  const md = checkSkillMd(skill, skillMd);
  if (!md.ok) throw skillError("skill_content", undefined, { reasons: md.reasons });
  await checkRoom(skill, total);

  // Pass 2: store what the bucket does not have.
  const stored = new Set<string>();
  for (const f of files) {
    if (f.size === 0 || stored.has(f.sha256)) continue;
    stored.add(f.sha256);
    if (await hasBlob(f)) continue;
    await storeBlob(f.sha256, unpack(bySha.get(f.sha256)!));
  }
  return finalizeVersion({ name: skill, files, note: input.note, who, skipped });
}

/**
 * Text files from Claude (MCP `phd_publish_skill`) or the dashboard's editor.
 * `merge` starts from the newest version and replaces, adds or removes the named files, so one
 * reference file of a large skill can be corrected without sending the rest.
 *
 * >>> RULE: a call whose answer was lost is sent again, and hears the same: no new version. The file to take out is gone by then, so
 * that is an error only when the newest version is not what the call makes (#card1797).
 */
export async function putText(nameRaw: unknown, body: unknown, who: Who): Promise<SkillCommitResult> {
  const name = requireName(nameRaw);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw skillError("bad_request");
  const raw = body as Record<string, unknown>;
  const writes = raw.files === undefined ? [] : raw.files;
  const removes = raw.remove === undefined ? [] : raw.remove;
  if (!Array.isArray(writes) || !Array.isArray(removes)) throw skillError("bad_request", "files is a list of { path, content }; remove is a list of paths.");
  checkNote(raw.note);
  if (raw.mode !== undefined && raw.mode !== "replace" && raw.mode !== "merge") throw skillError("bad_request", 'mode is "replace" or "merge".');
  if (writes.length === 0 && removes.length === 0) throw skillError("bad_request", "Send at least one file to write, or one path to remove.");

  const base = await newestFiles(name);
  const mode: "replace" | "merge" = raw.mode === "replace" || !base ? "replace" : "merge";
  if (mode === "replace" && removes.length) throw skillError("bad_request", "remove only applies when the change is merged into the newest version.");

  const cleanPath = (input: unknown): { path: string; key: string } => {
    const check = checkSkillPath(input);
    if (!check.ok) throw skillError("bad_path", check.message, typeof input === "string" ? { path: input.slice(0, 200) } : undefined);
    return { path: check.path, key: check.pathKey };
  };

  const result = new Map<string, SkillFile>();
  if (mode === "merge") for (const f of base!) result.set(skillPathKey(f.path), f);
  let absent = "";
  for (const r of new Set(removes as unknown[])) {
    const { path, key } = cleanPath(r);
    if (!result.delete(key)) absent ||= path;
  }

  const blobs: { sha256: string; data: Buffer }[] = [], written = new Set<string>();
  let total = 0;
  for (const w of writes as unknown[]) {
    if (typeof w !== "object" || w === null) throw skillError("bad_request", "Each file is { path, content }.");
    const { path: rawPath, content } = w as Record<string, unknown>;
    const { path, key } = cleanPath(rawPath);
    if (typeof content !== "string") throw skillError("bad_request", `Give the content of ${path} as text.`, { path });
    if (!isTextPath(path)) throw skillError("not_text", `${path} is not a text file. Add it with the folder upload or \`phd skills push\`.`, { path });
    if (written.has(key)) throw skillError("bad_path", `${path} is in files twice. Capital letters do not make another file. Nothing was saved.`, { path });
    written.add(key);
    const data = Buffer.from(content, "utf8");
    if (data.length > SKILL_LIMITS.textFileBytes) throw skillError("too_large", `${path} is larger than 2 MB, the most that can be sent as text.`, { path });
    total += data.length;
    if (total > SKILL_LIMITS.textRequestBytes) throw skillError("too_large", "One request can carry at most 8 MB of text.");
    const sha256 = sha256Of(data);
    result.set(key, { path, size: data.length, sha256 });
    blobs.push({ sha256, data });
  }

  const { files, bytes } = requireFiles([...result.values()]);
  if (absent && !await unchangedSkill(name, manifestDigest(name, files))) throw skillError("bad_path", `${absent} is not in this skill, so it cannot be taken out. Nothing was saved.`, { path: absent });
  await checkRoom(name, bytes);
  for (const b of blobs) await storeBlob(b.sha256, b.data);
  return finalizeVersion({ name, files, note: raw.note as string | undefined, who });
}
