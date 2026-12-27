import { getStore, getObjectStore } from "@/lib/store";
import { isKeyClash } from "@/lib/store/fsObjects";
import { assetFolder, assetKey } from "@/lib/assetKey";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "@/lib/sanitize";
import { SVG, typeForName } from "@/lib/contentType";
import { tell } from "@/lib/live";
import { json, fail, guard, projectGone, actorOf, unlessDeleted } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const MAX = 10 * 1024 * 1024; // 10 MB

/** List a project's assets (optionally ?folder=). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const folder = url.searchParams.get("folder") || undefined;
  return json(await (await getStore()).listAssets(id, folder, url.searchParams.get("app")));
}

/**
 * Upload an asset. Raw body = the file bytes; `?folder=&name=`.
 * >>> RESTRICTION: the object key is composed then path-guarded by the ObjectStore
 * (`safeKey`), and the filename is basename-only + character-stripped, so an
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
  const url = new URL(req.url);
  const folder = assetFolder(url.searchParams.get("folder") || "") || "assets";
  const name = (url.searchParams.get("name") || "file").split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX) return fail("file too large (max 10 MB)", 413);

  const contentType = typeForName(name);
  if (contentType === SVG && buf.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);
  const data: Buffer | string = contentType === SVG ? sanitizeSvg(buf.toString("utf8")) : buf;

  // App-scope: a Frappe bench app's assets are namespaced by app, so the same folder/name in a
  // different app can't collide in the object store. `app` is sanitised like the folder segment.
  const app = (url.searchParams.get("app") || "").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 100) || null;
  const key = assetKey(id, app, folder, name);
  const objects = getObjectStore();
  try { await objects.put(key, data, contentType); }
  catch (err) { if (isKeyClash(err)) return fail(err.message, 409); throw err; }   // a Mac's disk: "Logo.png" is "logo.png" there
  // id-stable: re-uploading the same app/folder/name updates the existing asset in place.
  const store = await getStore();
  const asset = await unlessDeleted(() => store.upsertAsset({ projectId: id, folder, name, key, contentType, size: buf.length, appRef: app }), "Upload it again to keep your file.");
  if (asset instanceof Response) return asset;
  // Somebody can have moved the file that was here meanwhile. The move deletes its old copy, and that was this one (#card1566).
  if (!(await objects.stat(key))) await objects.put(key, data, contentType);
  tell({ by: actorOf(req), text: `uploaded asset ${folder}/${name}`, area: "assets", projectId: id });
  return json(asset, 201);
}
