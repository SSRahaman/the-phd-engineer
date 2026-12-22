import "server-only";
import { createHash } from "node:crypto";
import { getDocStore, getStore } from "@/lib/store";
import type { Doc, DocInfo } from "@/lib/store/types";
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

export function entry(doc: Doc) {
  return { id: doc.id, path: docPath(doc), hash: doc.imageHash || digest(doc.content),
    updatedAt: doc.updatedAt, sourceTime: doc.sourceTime || doc.updatedAt, title: doc.title };
}

export async function manifest(projectId: string) {
  const files = (await (await getStore()).listDocs(projectId)).map(entry).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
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
