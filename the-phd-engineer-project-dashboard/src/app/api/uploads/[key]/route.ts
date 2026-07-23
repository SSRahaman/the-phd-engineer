import { getObjectStore } from "@/lib/store";
import { fail } from "@/lib/api";

type Ctx = { params: Promise<{ key: string }> };

const IMG_TYPE: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
};

/**
 * Serve a rich-text inline image by its `{id}.{ext}` key.
 * >>> RESTRICTION: the key is path-guarded (flat `[a-z0-9._-]` only, no slashes),
 * so it can only ever address one file under `rich/`. SVG is served sandboxed
 * (it was scrubbed on upload; sandbox is defense in depth).
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { key } = await ctx.params;
  if (!/^[a-zA-Z0-9._-]+$/.test(key) || key.includes("..")) return fail("bad key", 400);
  const ext = key.includes(".") ? key.split(".").pop()!.toLowerCase() : "";
  const contentType = IMG_TYPE[ext];
  if (!contentType) return fail("not found", 404);
  const buf = await getObjectStore().get(`rich/${key}`);
  if (!buf) return fail("not found", 404);
  const headers: Record<string, string> = { "content-type": contentType, "cache-control": "private, max-age=300" };
  if (contentType === "image/svg+xml") { headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"; headers["x-content-type-options"] = "nosniff"; }
  return new Response(new Uint8Array(buf), { headers });
}
