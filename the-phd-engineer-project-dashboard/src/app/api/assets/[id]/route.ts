import { getStore, getObjectStore } from "@/lib/store";
import { isKeyClash } from "@/lib/store/fsObjects";
import { cleanObjectKey } from "@/lib/store/objectKey";
import { isStaleDoc } from "@/lib/store/rows";
import type { Asset } from "@/lib/store/types";
import { assetFolder, assetKey } from "@/lib/assetKey";
import { fileHeaders } from "@/lib/contentType";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
/** The page shows this as it is. */
const DELETED = "This was deleted meanwhile. Load the page again.";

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
  if (!asset) return fail(DELETED, 404);
  const b = await readJson<{ tags?: string[]; folder?: string }>(req);

  if (b.folder !== undefined) {
    const folder = assetFolder(b.folder) || "assets";
    // Same composition the uploader used — the app scope must survive the move.
    const newKey = assetKey(asset.projectId, asset.appRef, folder, asset.name);
    // The store cleans a key, so "assets/." is the place it is in already. Its only copy would be deleted.
    if (cleanObjectKey(newKey) !== cleanObjectKey(asset.key)) {
      const objects = getObjectStore(), there = await store.getAssetAt(asset.projectId, folder, asset.name, asset.appRef);
      if (there && there.id !== id) return fail(`The folder ${folder} already has a file named ${asset.name}. Delete that one first, or keep this one where it is.`, 409);
      const bytes = await objects.get(asset.key);
      if (bytes) {
        try { await objects.put(newKey, bytes, asset.contentType); }
        catch (err) { if (isKeyClash(err)) return fail(err.message, 409); throw err; }
      }
      /*
        >>> RULE: the old copy goes last, when the new place is written down (#card1566). That write can fail, and
        somebody can delete or move the asset in the same moment. Then only a copy that nothing names may go:
        not the row, which can be stored although an error came back, and not the Bin. After a move that is stored,
        the old copy stays only when a file of that name was uploaded to the old folder meanwhile.
      */
      let moved: Asset | null = null;
      try { moved = await store.moveAsset(id, folder, newKey, asset); }
      catch (err) { if (isStaleDoc(err)) return fail("Somebody else has just changed this file. Load the page again.", 409); throw err; }
      finally {
        const again = moved && await store.getAssetAt(asset.projectId, asset.folder, asset.name, asset.appRef).catch(() => asset);
        const spare = again ? [] : moved ? [asset.key] : await store.unreferenced([asset.key, newKey]).catch(() => []);
        for (const key of spare) await objects.delete(key).catch(() => {});
      }
      return moved ? json(moved) : fail(DELETED, 404);
    }
  }
  if (Array.isArray(b.tags)) {
    const saved = await store.updateAsset(id, { tags: b.tags.slice(0, 30).map((t) => String(t).slice(0, 40)) });
    return saved ? json(saved) : fail(DELETED, 404);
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
