import { getStore, getObjectStore } from "@/lib/store";
import { fileHeaders } from "@/lib/contentType";
import { fail } from "@/lib/api";
import { readDriveFile } from "@/lib/storeFile";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Serve a Drive file's bytes (view/download).
 * >>> RESTRICTION: the headers come from lib/contentType, which re-checks the STORED type at read time
 * (files uploaded before the type allow-list may carry `text/html`), sends nosniff + a sandbox CSP on
 * every file, and makes anything that is not a raster image an attachment.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const node = await (await getStore()).getDriveNode(id);
  if (!node || node.kind !== "file" || !node.objectKey) return fail("not found", 404);
  const now = await readDriveFile(node, (key) => getObjectStore().get(key));
  if (!now) return fail("object missing", 404);
  const download = new URL(req.url).searchParams.get("download") === "1";
  const headers = fileHeaders(now.file.contentType, { name: now.file.name, cache: "private, max-age=60", download });
  return new Response(new Uint8Array(now.got), { headers });
}
