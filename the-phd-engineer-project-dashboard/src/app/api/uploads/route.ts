import { getObjectStore } from "@/lib/store";
import { sanitizeSvg } from "@/lib/sanitize";
import { json, fail, guard } from "@/lib/api";
import { nanoid } from "nanoid";

/**
 * Inline-image store for rich-text fields: paste/drop an image, get back a URL to
 * embed as <img src>. Kept OUT of Drive (these aren't files the user manages) —
 * stored under the object key `rich/{id}.{ext}` with no DB row; the serve route
 * reconstructs the key and infers the type from the extension.
 *
 * >>> RESTRICTION: images only (the sanitizer would strip anything else from the
 * body anyway), ≤10 MB, SVG scrubbed before storage. Raw body = bytes; `?name=`.
 */
const MAX = 10 * 1024 * 1024;
const IMG_TYPE: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
};

export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const name = new URL(req.url).searchParams.get("name") || "";
  const ctHeader = (req.headers.get("content-type") || "").split(";")[0].trim();
  const extFromName = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const extFromType = Object.keys(IMG_TYPE).find((e) => IMG_TYPE[e] === ctHeader);
  const ext = (IMG_TYPE[extFromName] ? extFromName : extFromType) || "";
  if (!ext) return fail("only image uploads are allowed here (png, jpg, gif, webp, svg)");

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("empty upload");
  if (buf.length > MAX) return fail("image too large (max 10 MB)", 413);

  const contentType = IMG_TYPE[ext];
  const data: Buffer | string = ext === "svg" ? sanitizeSvg(buf.toString("utf8")) : buf;
  const key = `${nanoid()}.${ext}`;
  await getObjectStore().put(`rich/${key}`, data, contentType);
  return json({ url: `/api/uploads/${key}` }, 201);
}
