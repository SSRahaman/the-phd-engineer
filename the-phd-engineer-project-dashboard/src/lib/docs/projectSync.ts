import "server-only";
import { createHash } from "node:crypto";
import { getDocStore, getStore } from "@/lib/store";
import type { Doc, DocHash, DocInfo } from "@/lib/store/types";
import { checkDocPath } from "./paths";
import { StaleDoc } from "../store/rows";

export const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
import { documentationRemoved as deleted } from "../store/collections";
export { documentationReports as reports, documentationRemoved as deleted } from "../store/collections";
export const fileId = (project: string, path: string) => "file-" + digest(project + "\0" + path.normalize("NFC").toLowerCase());
export const imageKey = (project: string, sha: string) => "documentation/" + project + "/" + sha;
export const imageTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

export function docPath(doc: DocInfo) {
  return doc.syncPath || (doc.kind === "dev" ? "dev" : "user") + " documentation/page-" + doc.id + ".md";
}

/**
 * Does another page already have this path? For a file the project has no synced page for yet.
 *
 * >>> WHY this does not list the project's pages: Firestore bills each page a list returns, so a first
 * upload of 1,350 pages read 900,000 of them (#card1354). A page that came from a sync is found by its
 * id, which is made from its path (`fileId`), and the caller has looked there. What is left is a page
 * written in the dashboard. Its file is named after its id (`docPath`), and only a file with such a
 * name can meet it, so only then are the pages read.
 * >>> RULE: a new way to give a page a path must use `fileId` for its id, or be looked up here.
 */
export async function pathTaken(projectId: string, path: string): Promise<boolean> {
  if (!/^(dev|user) documentation\/page-[^/]+$/i.test(path)) return false;
  return (await (await getStore()).listDocInfo(projectId)).some(d => docPath(d).toLowerCase() === path.toLowerCase());
}

export function parseFile(raw: unknown) {
  const p = checkDocPath(raw);
  if (!p.ok || p.segments.some(s => s.startsWith(".")) || p.segments.length < 2) return null;
  const [dir, folder] = p.segments;
  const kind = dir === "dev documentation" ? "dev" : dir === "user documentation" ? "user" : null;
  if (!kind) return null;
  const ext = p.path.split(".").at(-1)!.toLowerCase();
  const image = kind === "user" && folder === "screen shots" && p.segments.length > 2;
  if (image ? !Object.hasOwn(imageTypes, ext) : !/\.md$/i.test(p.path)) return null;
  return { path: p.path, kind, mime: image ? imageTypes[ext] : null } as const;
}

export function matchesImage(buf: Buffer, mime: string) {
  const head = buf.subarray(0, 12).toString("hex");
  if (mime === "image/png") return head.startsWith("89504e470d0a1a0a");
  if (mime === "image/jpeg") return head.startsWith("ffd8ff");
  if (mime === "image/gif") return /^47494638(37|39)61/.test(head);
  return /^52494646.{8}57454250/.test(head);
}

export function entry(doc: Doc | DocHash) {
  return { id: doc.id, path: docPath(doc), hash: "hash" in doc ? doc.hash : doc.imageHash || digest(doc.content),
    updatedAt: doc.updatedAt, sourceTime: doc.sourceTime || doc.updatedAt, title: doc.title };
}

/** `pages` = the project's pages (`listDocHashes(projectId)`) when the caller has read them. */
export async function manifest(projectId: string, pages?: DocHash[]) {
  const files = (pages ?? await (await getStore()).listDocHashes(projectId)).map(entry).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const removed = await (await getDocStore()).query<{at: string}>(deleted(projectId));
  const latest = [...files.map(f => f.updatedAt), ...removed.map(r => r.at)].sort().at(-1) ?? null;
  return { files, latest, version: digest(JSON.stringify(files.map(f => [f.path,f.hash,f.updatedAt]))) };
}

// Record removals before deleting, so an offline clone cannot recreate a page
// from a pre-deletion checkout. A live row always takes precedence over this marker.
export async function removePage(doc: Doc, expected: string) {
  if (doc.updatedAt !== expected) throw new StaleDoc();
  if (!doc.appRef) {
    const path = docPath(doc);
    await (await getDocStore()).set(deleted(doc.projectId), fileId(doc.projectId, path), { at: new Date().toISOString() });
  }
  await (await getStore()).deleteDoc(doc.id, expected);
}
