import { getStore, getObjectStore } from "@/lib/store";
import { isKeyClash } from "@/lib/store/fsObjects";
import { assetKey } from "@/lib/assetKey";
import { fileHeaders } from "@/lib/contentType";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Serve an asset's bytes (open read — used in <img src>).
 * >>> RESTRICTION: the headers come from lib/contentType, which re-checks the STORED type at read
 * time (assets uploaded before the type allow-list may carry `text/html`), sends nosniff + a sandbox
 * CSP on every file, and makes anything that is not a raster image an attachment.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const asset = await (await getStore()).getAsset(id);
  if (!asset) return fail("asset not found", 404);
  const buf = await getObjectStore().get(asset.key);
  if (!buf) return fail("asset object missing", 404);
  return new Response(new Uint8Array(buf), { headers: fileHeaders(asset.contentType, { name: asset.name, cache: "private, max-age=300" }) });
}

/**
 * Update an asset: set `tags` (searchable), OR `folder` to move it (which also
 * moves the object bytes to the new path-guarded key). Body: { tags?, folder? }.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const asset = await store.getAsset(id);
  if (!asset) return fail("asset not found", 404);
  const b = await readJson<{ tags?: string[]; folder?: string }>(req);

  if (b.folder !== undefined) {
    const folder = b.folder.replace(/\.\./g, "").replace(/[^a-zA-Z0-9._/-]/g, "").replace(/^\/+|\/+$/g, "") || "assets";
    // Same composition the uploader used — the app scope must survive the move.
    const newKey = assetKey(asset.projectId, asset.appRef, folder, asset.name);
    if (newKey !== asset.key) {
      const bytes = await getObjectStore().get(asset.key);
      if (bytes) {
        // The old copy goes only once the new one is stored, so a refused move loses nothing.
        try { await getObjectStore().put(newKey, bytes, asset.contentType); }
        catch (err) { if (isKeyClash(err)) return fail(err.message, 409); throw err; }
        await getObjectStore().delete(asset.key);
      }
      const moved = await store.moveAsset(id, folder, newKey);
      return moved ? json(moved) : fail("asset not found", 404);
    }
  }
  if (Array.isArray(b.tags)) {
    const saved = await store.updateAsset(id, { tags: b.tags.slice(0, 30).map((t) => String(t).slice(0, 40)) });
    return saved ? json(saved) : fail("asset not found", 404);
  }
  return json(asset);
}

/**
 * Delete an asset — it goes to the BIN, restorable.
 * >>> The OBJECT BYTES are intentionally left in place: they are removed only when the bin entry
 * is purged (see /api/trash/[id]), so restoring an asset still resolves to its file.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteAsset(id);
  return json({ ok: true, binned: true });
}
