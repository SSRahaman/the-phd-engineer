import { getStore, getObjectStore } from "@/lib/store";
import { sanitizeSvg } from "@/lib/sanitize";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard } from "@/lib/api";

const MAX = 50 * 1024 * 1024; // 50 MB
const EXT_TYPE: Record<string, string> = {
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  pdf: "application/pdf", md: "text/markdown", txt: "text/plain", json: "application/json", csv: "text/csv",
};

/**
 * Upload a file into Drive. Raw body = bytes; `?parent=&name=`. Id-stable (upsert
 * on parent+name). SVGs sanitized; object key is `drive/{nodeId}` (path-guarded).
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const url = new URL(req.url);
  const parentId = url.searchParams.get("parent") || null;
  const name = (url.searchParams.get("name") || "file").split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "file";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX) return fail("file too large (max 50 MB)", 413);

  let contentType = EXT_TYPE[ext] || req.headers.get("content-type") || "application/octet-stream";
  let data: Buffer | string = buf;
  if (contentType === "image/svg+xml" || ext === "svg") { contentType = "image/svg+xml"; data = sanitizeSvg(buf.toString("utf8")); }

  const node = await (await getStore()).upsertDriveFile({ parentId, name, contentType, size: buf.length, addedBy: req.headers.get("authorization") ? "ai" : "you" });
  await getObjectStore().put(node.objectKey!, data, contentType);
  recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `uploaded ${name} to Drive`, kind: "drive" });
  return json(node, 201);
}
