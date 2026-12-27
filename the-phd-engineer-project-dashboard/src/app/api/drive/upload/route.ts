import { getStore, getObjectStore } from "@/lib/store";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "@/lib/sanitize";
import { SVG, typeForName } from "@/lib/contentType";
import { MAX_UPLOAD_BODY, sizeLabel } from "@/lib/auth/policy";
import { tell } from "@/lib/live";
import { json, fail, guard, actorOf, unlessDeleted } from "@/lib/api";

/**
 * Upload a file into Drive. Raw body = bytes; `?parent=&name=`. Id-stable (upsert
 * on parent+name). SVGs sanitized; object key is `drive/{nodeId}` (path-guarded).
 * >>> RESTRICTION: the stored type comes from the name's extension only (lib/contentType) — the
 * request's Content-Type is never stored, or a caller could save `text/html` and have it served as a
 * page on this origin. The SVG scrub runs exactly when that stored type is SVG: a header that only
 * CLAIMS SVG on a .png used to send the PNG through a UTF-8 round trip and corrupt it, and a name
 * with no known type is stored as an octet-stream download, which nothing renders.
 * >>> RESTRICTION: the size limit is the request limit the proxy already enforces (lib/auth/policy):
 * a separate, larger number here could never be reached and only misled the reader. An SVG is
 * refused over 2 MB before it is scrubbed.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const url = new URL(req.url);
  const parentId = url.searchParams.get("parent") || null;
  const name = (url.searchParams.get("name") || "file").split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "file";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX_UPLOAD_BODY) return fail(`The file is larger than ${sizeLabel(MAX_UPLOAD_BODY)}, the most the Drive takes in one upload.`, 413);

  const contentType = typeForName(name);
  if (contentType === SVG && buf.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);
  const data: Buffer | string = contentType === SVG ? sanitizeSvg(buf.toString("utf8")) : buf;

  const store = await getStore();
  const node = await unlessDeleted(() => store.upsertDriveFile({ parentId, name, contentType, size: buf.length, addedBy: actorOf(req) }), "Upload it again to keep your file.");
  if (node instanceof Response) return node;
  await getObjectStore().put(node.objectKey!, data, contentType);
  tell({ by: actorOf(req), text: `uploaded ${name} to Drive`, area: "drive" });
  return json(node, 201);
}
