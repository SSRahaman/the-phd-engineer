import { entriesOf, heldIn, newestFirst, scopeOf, wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { assetFolder, NO_FOLDER } from "@/lib/assetKey";
import { assetFileName } from "@/lib/fileName";
import { assetKey, holds, storeFile } from "@/lib/storeFile";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "@/lib/sanitize";
import { SVG, typeForName } from "@/lib/contentType";
import { tell } from "@/lib/live";
import { doneBy, json, fail, guard, projectGone, wrongQuery, notOneOf, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const MAX = 10 * 1024 * 1024; // 10 MB

/** List a project's assets (optionally ?folder=). `?app=` lists those of one app of a bench; with `&all=1` the bench's follow them, as Claude may use both. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams, app = q.get("app"), store = await getStore();
  const asked = q.get("folder"), folder = asked ? assetFolder(asked) || "assets" : undefined;
  const list = (of: string | null) => store.listAssets(id, folder, of);
  if (q.get("all") === "1") return json(await heldIn(await scopeOf(store, id, app), list));
  // The folder that an upload with this name goes into: the page asks here which names are taken there, under this name alone.
  return json(await (folder ? list(app) : entriesOf(await scopeOf(store, id, app), list, newestFirst)));
}

/**
 * Upload an asset. Raw body = the file bytes; `?folder=&name=`. When the folder has a file of that name, this is its new
 * version: it keeps its id, so a logo or an icon shows the new picture, and what it held goes to the Bin (`replaced` in
 * the answer). `taken=both` leaves it alone and stores this one under the next free name.
 * >>> RESTRICTION: the object key is composed then path-guarded by the ObjectStore
 * (`safeKey`), and `assetKey` puts only plain letters of the name into it, so an
 * upload can never escape its `assets/{projectId}/` prefix. SVGs are sanitized
 * (scripts/handlers/foreignObject stripped) before storage; served sandboxed.
 * >>> RESTRICTION: the stored type comes from the name's extension only (lib/contentType). The
 * request's Content-Type is never stored — `text/html` kept from a header was served back as a page
 * on this origin. The SVG scrub runs exactly when that stored type is SVG (a header claiming SVG on
 * a .png must not push the PNG through a UTF-8 round trip), and an SVG over 2 MB is refused first.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const url = new URL(req.url), taken = url.searchParams.get("taken") ?? undefined;
  // App-scope: the same folder and name in another app of a bench is another file. `Both` replaced the file that was to stay.
  const app = url.searchParams.get("app")?.trim() || null;
  const into = url.searchParams.get("folder") || "assets", folder = assetFolder(into);
  const strange = wrongQuery(req, "app", "folder", "name", "taken") ?? notOneOf("taken", taken, ["both", "replace"]) ?? tooLong("The folder name", into, 120) ?? await wrongApp(id, app); if (strange) return strange;
  if (!folder) return fail(NO_FOLDER);
  const asked = assetFileName(url.searchParams.get("name") || ""), both = taken === "both";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("The file is empty.");
  if (buf.length > MAX) return fail("A file can have 10 MB at most here.", 413);

  const contentType = typeForName(asked);
  if (contentType === SVG && buf.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);
  const data: Buffer | string = contentType === SVG ? sanitizeSvg(buf.toString("utf8")) : buf;

  const store = await getStore(), there = both ? null : await store.getAssetAt(id, folder, asked, app);
  if (there && await holds(there.key, data)) return json({ ...there, replaced: false }, 201);
  const name = both ? await store.freeAssetName(id, folder, asked, app) : asked, key = assetKey(id, name), who = doneBy(req);
  const asset = await storeFile(key, data, contentType, () => store.upsertAsset({ projectId: id, folder, name, key, contentType, size: buf.length, appRef: app, ...who }));
  tell({ by: who.by, text: `uploaded asset ${folder}/${name}`, area: "assets", projectId: id });
  return json(asset, 201);
}
