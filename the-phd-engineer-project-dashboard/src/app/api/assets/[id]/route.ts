import { getStore, getObjectStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import { assetFolder, NO_FOLDER } from "@/lib/assetKey";
import { fileHeaders } from "@/lib/contentType";
import { doneBy, json, fail, guard, readJson, notText, withBody, tooLong, wrongTags } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
/** Which tags there were: any list of texts, because one from before the limits can hold more of them, or longer ones. */
const isTexts = (list: unknown): boolean => Array.isArray(list) && list.every((t) => typeof t === "string");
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
 * Update an asset: set `tags` (searchable), move it to `folder`, or both. Its bytes stay where they are. Body: { tags?, tagsWas?, folder? }.
 * `tagsWas` are the tags the edit started from: 409, and nothing saved, when they are others by now.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const asset = await store.getAsset(id);
  if (!asset) return fail(DELETED, 404);
  const b = await readJson<{ tags?: string[]; tagsWas?: string[]; folder?: string }>(req, { tags: 1, tagsWas: 1, folder: 1 });
  const wrong = notText(b, "folder") ?? tooLong("The folder name", b.folder, 120) ?? wrongTags(b.tags, 30, 40); if (wrong) return wrong;
  if (!isTexts(b.tagsWas ?? [])) return fail("tagsWas must be a list of texts. Nothing was saved.");

  const folder = b.folder == null ? null : assetFolder(b.folder);
  if (folder === "") return fail(NO_FOLDER);

  let now = asset;
  if (folder && folder !== asset.folder) {
    const there = await store.getAssetAt(asset.projectId, folder, asset.name, asset.appRef);
    if (there && there.id !== id) return fail(`The folder ${folder} already has a file named ${asset.name}. Delete that one first, or keep this one where it is.`, 409);
    try { const moved = await store.moveAsset(id, folder, asset); if (!moved) return fail(DELETED, 404); now = moved; }
    catch (err) { if (isStaleDoc(err)) return fail("Somebody else changed this file meanwhile. Nothing was saved. Look at it and try again.", 409); throw err; }
  }
  if (b.tags) {
    try { const saved = await store.updateAsset(id, { tags: b.tags }, b.tagsWas ?? undefined); if (!saved) return fail(DELETED, 404); now = saved; }
    catch (err) { if (isStaleDoc(err)) return fail("Somebody else changed the tags of this file meanwhile. Nothing was saved. Look at them and try again.", 409); throw err; }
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
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteAsset(id, doneBy(req)))) return fail("There is no such file. Nothing was deleted.", 404);
  return json({ ok: true, binned: true });
}
