import "server-only";
import { getObjectStore, getStore } from "@/lib/store";
import type { Doc, DocInfo } from "@/lib/store/types";
import { ZipWriter } from "@/lib/skills/zip";
import { deflateRaw } from "@/lib/skills/zipNode";
import { digest, docPath, imageKey, matchesImage, parseFile, imageTypes } from "./projectSync";
import { rewriteScreenshots } from "./images";
import { fail } from "@/lib/api";
import { posix } from "node:path";
import { ATTACHMENT_ID, getAttachment } from "@/lib/attachments";
import { fileHeaders } from "@/lib/contentType";

export type Audience = "all" | "dev" | "user";
/** Is this page part of a selection? */
export const selected = (d: Pick<Doc, "projectId" | "appRef" | "kind">, projectId: string, app: string | null, audience: Audience): boolean =>
  d.projectId === projectId && (d.appRef || null) === app && (audience === "all" || d.kind === audience);
/** The pages and pictures of a selection, without their text. A single page brings the pictures it shows. */
export async function docsFor(projectId: string, app: string | null, audience: Audience, pageId?: string | null): Promise<DocInfo[]> {
  const store = await getStore();
  const rows = (await store.listDocInfo(projectId, audience === "all" ? undefined : audience, app))
    .filter(d => selected(d, projectId, app, audience));
  if (!pageId) return rows;
  const page = rows.find(d => d.id === pageId && !d.imageHash);
  const doc = page && await store.getDoc(page.id);
  if (!doc) return [];
  const shown = new Set([page]);
  rewriteScreenshots(doc, rows.filter(d => d.imageHash), image => { shown.add(image); return ""; });
  return [...shown];
}

/** The same rows with their text, in the same order. */
export async function withText(rows: DocInfo[]): Promise<Doc[]> {
  const store = await getStore();
  if (rows.length < 2) return (await Promise.all(rows.map(d => store.getDoc(d.id)))).filter(d => d !== null);
  const all = new Map((await store.listDocs(rows[0].projectId, undefined, rows[0].appRef)).map(d => [d.id, d]));
  return rows.flatMap(d => all.get(d.id) ?? []);
}

async function screenshot(d: DocInfo) {
  const parsed = parseFile(docPath(d));
  if (!parsed?.mime || parsed.kind !== d.kind || !d.imageHash || !/^[a-f0-9]{64}$/.test(d.imageHash)) return null;
  const bytes = await getObjectStore().get(imageKey(d.projectId, d.imageHash));
  if (!bytes || digest(bytes) !== d.imageHash || !matchesImage(bytes, parsed.mime)) return null;
  return { bytes, mime: parsed.mime };
}

export async function screenshotResponse(d: DocInfo) {
  const image = await screenshot(d);
  if (!image) return fail("Not available", 404);
  return new Response(new Uint8Array(image.bytes), { headers: fileHeaders(image.mime, { name: d.title, cache: "private, no-store" }) });
}

// A screenshot pasted in the web editor has an attachment URL instead of a
// relative path. Include only references inside the granted pages, and only
// raster attachments belonging to this same project.
// It starts at "](" and looks back for the "![", as `rewriteScreenshots` does (#card1565).
const embedded = /\]\((?<=!\[[^\]]*\]\()\/api\/uploads\/([\w-]+\.(?:png|jpe?g|gif|webp))\)/gi;
export function mapUploads(content: string, url: (id: string) => string) {
  return content.replace(embedded, (original, id) => ATTACHMENT_ID.test(id) ? "](" + url(id) + ")" : original);
}

async function pastedImage(project: string, id: string) {
  const record = await getAttachment(id);
  const mime = imageTypes[id.split(".").at(-1)!];
  if (!mime || !record || record.projectId !== project || record.key !== "rich/" + id || record.contentType !== mime) return null;
  const bytes = await getObjectStore().get(record.key);
  return bytes && matchesImage(bytes, mime) ? { bytes, mime } : null;
}

export async function uploadResponse(rows: Doc[], id: string) {
  const page = rows.find(d => !d.imageHash && Array.from(d.content.matchAll(embedded)).some(m => m[1] === id));
  const image = page && await pastedImage(page.projectId,id);
  if (!image) return fail("Not available", 404);
  return new Response(new Uint8Array(image.bytes), {headers:fileHeaders(image.mime, { name:id, cache:"private, no-store" })});
}

export function documentationZip(rows: Doc[]) {
  if (!rows.length) return fail("There are no documents in this selection.", 404);
  const names = new Set<string>();
  const entries: { d: Doc; name: string }[] = [];
  const uploads = new Map<string, string>();
  for (const d of rows) {
    const info = parseFile(docPath(d));
    const key = info?.path.normalize("NFC").toLowerCase();
    if (!info || !key || info.kind !== d.kind || !!info.mime !== !!d.imageHash || names.has(key))
      return fail("Check for invalid or duplicate documentation paths before exporting.", 409);
    names.add(key);
    entries.push({ d, name: "phd documentation/" + info.path });
  }
  // Fetch one screenshot at a time and respect backpressure on large exports.
  const writer = new ZipWriter(deflateRaw);
  let at = 0;
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (at === entries.length) {
        controller.enqueue(writer.finish());
        controller.close();
        return;
      }
      const { d, name } = entries[at++];
      let content = d.content;
      if (!d.imageHash) {
        for (const match of content.matchAll(embedded)) {
          const id = match[1];
          if (uploads.has(id) || !ATTACHMENT_ID.test(id)) continue;
          const asset = await pastedImage(d.projectId, id);
          if (!asset) continue;
          const path = "phd documentation/embedded/" + id;
          controller.enqueue(writer.add(path,asset.bytes));
          uploads.set(id,path);
        }
        content = mapUploads(content, id => {
          const path = uploads.get(id);
          return path ? posix.relative(posix.dirname(name), path) : "/api/uploads/" + id;
        });
      }
      const bytes = d.imageHash ? (await screenshot(d))?.bytes : Buffer.from(content);
      if (!bytes) throw new Error("A screenshot is unavailable. Check documentation sync.");
      controller.enqueue(writer.add(name, bytes));
    },
  }), { headers: {
    "content-disposition": 'attachment; filename="phd-documentation.zip"',
    "content-type": "application/zip", "cache-control": "private, no-store", "x-content-type-options": "nosniff",
  } });
}
