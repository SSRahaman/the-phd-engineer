import { getStore, getObjectStore } from "@/lib/store";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Serve a Drive file's bytes (view/download). SVG served sandboxed. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const node = await (await getStore()).getDriveNode(id);
  if (!node || node.kind !== "file" || !node.objectKey) return fail("not found", 404);
  const buf = await getObjectStore().get(node.objectKey);
  if (!buf) return fail("object missing", 404);
  const download = new URL(req.url).searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "content-type": node.contentType || "application/octet-stream",
    "cache-control": "private, max-age=60",
  };
  if (download) headers["content-disposition"] = `attachment; filename="${node.name.replace(/"/g, "")}"`;
  if (node.contentType === "image/svg+xml") { headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"; headers["x-content-type-options"] = "nosniff"; }
  return new Response(new Uint8Array(buf), { headers });
}
