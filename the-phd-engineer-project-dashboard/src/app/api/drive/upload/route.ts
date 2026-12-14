import { getStore, getObjectStore } from "@/lib/store";
import { sanitizeSvg } from "@/lib/sanitize";
import { SVG, isSvg, typeForName } from "@/lib/contentType";
import { tell } from "@/lib/live";
import { json, fail, guard, actorOf } from "@/lib/api";

const MAX = 50 * 1024 * 1024; // 50 MB

/**
 * Upload a file into Drive. Raw body = bytes; `?parent=&name=`. Id-stable (upsert
 * on parent+name). SVGs sanitized; object key is `drive/{nodeId}` (path-guarded).
 * >>> RESTRICTION: the stored type comes from the name's extension only (lib/contentType) — the
 * request's Content-Type is never stored, or a caller could save `text/html` and have it served as a
 * page on this origin. It is read only to scrub anything the caller itself calls an SVG.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const url = new URL(req.url);
  const parentId = url.searchParams.get("parent") || null;
  const name = (url.searchParams.get("name") || "file").split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "file";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX) return fail("file too large (max 50 MB)", 413);

  const contentType = typeForName(name);
  const data: Buffer | string = contentType === SVG || isSvg(req.headers.get("content-type")) ? sanitizeSvg(buf.toString("utf8")) : buf;

  const node = await (await getStore()).upsertDriveFile({ parentId, name, contentType, size: buf.length, addedBy: actorOf(req) });
  await getObjectStore().put(node.objectKey!, data, contentType);
  tell({ by: actorOf(req), text: `uploaded ${name} to Drive`, area: "drive" });
  return json(node, 201);
}
