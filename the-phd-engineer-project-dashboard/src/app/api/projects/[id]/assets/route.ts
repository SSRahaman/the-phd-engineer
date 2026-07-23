import { getStore, getObjectStore } from "@/lib/store";
import { sanitizeSvg } from "@/lib/sanitize";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const MAX = 10 * 1024 * 1024; // 10 MB
const EXT_TYPE: Record<string, string> = {
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", ico: "image/x-icon", pdf: "application/pdf",
};

/** List a project's assets (optionally ?folder=). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const folder = new URL(req.url).searchParams.get("folder") || undefined;
  return json(await (await getStore()).listAssets(id, folder));
}

/**
 * Upload an asset. Raw body = the file bytes; `?folder=&name=`.
 * >>> RESTRICTION: the object key is composed then path-guarded by the ObjectStore
 * (`safeKey`), and the filename is basename-only + character-stripped, so an
 * upload can never escape its `assets/{projectId}/` prefix. SVGs are sanitized
 * (scripts/handlers/foreignObject stripped) before storage; served sandboxed.
 */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const folder = (url.searchParams.get("folder") || "assets").replace(/\.\./g, "").replace(/[^a-zA-Z0-9._/-]/g, "").replace(/^\/+|\/+$/g, "") || "assets";
  const name = (url.searchParams.get("name") || "file").split(/[/\\]/).pop()!.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX) return fail("file too large (max 10 MB)", 413);

  let contentType = EXT_TYPE[ext] || req.headers.get("content-type") || "application/octet-stream";
  let data: Buffer | string = buf;
  if (contentType === "image/svg+xml" || ext === "svg") { contentType = "image/svg+xml"; data = sanitizeSvg(buf.toString("utf8")); }

  const key = `assets/${id}/${folder}/${name}`;
  await getObjectStore().put(key, data, contentType);
  // id-stable: re-uploading the same folder/name updates the existing asset in place.
  const asset = await (await getStore()).upsertAsset({ projectId: id, folder, name, key, contentType, size: buf.length });
  recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `uploaded asset ${folder}/${name}`, kind: "asset", projectId: id });
  return json(asset, 201);
}
