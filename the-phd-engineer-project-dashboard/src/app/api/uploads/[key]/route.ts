import { getObjectStore } from "@/lib/store";
import { imageTypeFor } from "@/lib/attachments";
import { fileHeaders } from "@/lib/contentType";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ key: string }> };

/**
 * Serve a rich-text inline image by its `{id}.{ext}` key.
 * >>> RESTRICTION: the key is path-guarded (flat `[a-z0-9._-]` only, no slashes),
 * so it can only ever address one file under `rich/`, and only an image extension resolves (an own
 * key of the table: `x.constructor` is not one).
 * The headers come from lib/contentType like every other stored file: nosniff + a sandbox CSP
 * always, and an SVG (scrubbed on upload) is an attachment if opened directly — <img> still shows it.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { key } = await ctx.params;
  if (!/^[a-zA-Z0-9._-]+$/.test(key) || key.includes("..")) return fail("bad key", 400);
  const ext = key.includes(".") ? key.split(".").pop()!.toLowerCase() : "";
  const contentType = imageTypeFor(ext);
  if (!contentType) return fail("not found", 404);
  const buf = await getObjectStore().get(`rich/${key}`);
  if (!buf) return fail("not found", 404);
  return new Response(new Uint8Array(buf), { headers: fileHeaders(contentType, { name: key, cache: "private, max-age=300" }) });
}
