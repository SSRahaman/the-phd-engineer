import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Serve an asset's bytes (open read — used in <img src>). SVGs get a strict
 * sandbox CSP + nosniff so a served SVG can never execute in the page context.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const asset = await (await getStore()).getAsset(id);
  if (!asset) return fail("asset not found", 404);
  const buf = await getObjectStore().get(asset.key);
  if (!buf) return fail("asset object missing", 404);
  const headers: Record<string, string> = { "content-type": asset.contentType, "cache-control": "private, max-age=300" };
  if (asset.contentType === "image/svg+xml") {
    headers["content-security-policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    headers["x-content-type-options"] = "nosniff";
  }
  return new Response(new Uint8Array(buf), { headers });
}

/** Delete an asset (row + object). */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const asset = await store.getAsset(id);
  if (asset) { await getObjectStore().delete(asset.key); await store.deleteAsset(id); }
  return json({ ok: true });
}
