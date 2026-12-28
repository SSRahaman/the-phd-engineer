import { getStore, getObjectStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import { assetFolder } from "@/lib/assetKey";
import { fileHeaders } from "@/lib/contentType";
import { doneBy, json, fail, guard, readJson, notText, withBody, tooLong, wrongTags } from "@/lib/api";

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
 * Update an asset: set `tags` (searchable), move it to `folder`, or both. Its bytes stay where they are. Body: { tags?, folder? }.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const asset = await store.getAsset(id);
  if (!asset) return fail(DELETED, 404);
  const b = await readJson<{ tags?: string[]; folder?: string }>(req, { tags: 1, folder: 1 });
  const wrong = notText(b, "folder") ?? tooLong("The folder name", b.folder, 120) ?? wrongTags(b.tags, 30, 40); if (wrong) return wrong;

  let now = asset;
  if (b.folder !== undefined) {
    const folder = assetFolder(b.folder) || "assets";
    if (folder !== asset.folder) {
      const there = await store.getAssetAt(asset.projectId, folder, asset.name, asset.appRef);
      if (there && there.id !== id) return fail(`The folder ${folder} already has a file named ${asset.name}. Delete that one first, or keep this one where it is.`, 409);
      try { const moved = await store.moveAsset(id, folder, asset); if (!moved) return fail(DELETED, 404); now = moved; }
      catch (err) { if (isStaleDoc(err)) return fail("Somebody else has just changed this file. Load the page again.", 409); throw err; }
    }
  }
  if (b.tags) {
    const saved = await store.updateAsset(id, { tags: b.tags }); if (!saved) return fail(DELETED, 404);
    now = saved;
  }
  return json(now);
}

/**
 * Delete an asset — it goes to the BIN, restorable.
 * >>> The OBJECT BYTES are intentionally left in place: they are removed only when the bin entry
 * is purged (see /api/trash/[id]), so restoring an asset still resolves to its file.
 */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params, store = await getStore();
  if (!(await store.getAsset(id))) return fail("This was deleted already. Load the page again.", 404);
  await store.deleteAsset(id, doneBy(req));
  return json({ ok: true, binned: true });
}
