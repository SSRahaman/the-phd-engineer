import { caller, fail, json, notOneOf, wrongQuery } from "@/lib/api";
import { getStore } from "@/lib/store";
import { publish } from "@/lib/live";
import { MAX_IMAGE_BYTES, attachmentUrl, imageExt, saveAttachment } from "@/lib/attachments";
import { MAX_SVG_BYTES, SVG_TOO_LARGE } from "@/lib/sanitize";

/**
 * Attach an image through a prompt or an editor: paste / drop / pick it, get back a URL to embed
 * as `<img src>`. The bytes go to the object store under `rich/`; a record says which project it
 * belongs to, where it came from and who added it — so it shows up under Files and can be
 * deleted there (see lib/attachments.ts).
 *
 * `POST /api/uploads?name=<file name>&project=<id>&source=paste|drop|pick|api`  body = the bytes
 *
 * >>> RESTRICTION: images only (the sanitizer strips anything else from rich text anyway),
 * ≤ 10 MB, SVG ≤ 2 MB and scrubbed before it is stored.
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  const q = new URL(req.url).searchParams, strange = wrongQuery(req, "name=", "project", "source") ?? notOneOf("source", q.get("source") ?? undefined, ["paste", "drop", "pick", "api"]); if (strange) return strange;
  const name = q.get("name") || "";
  const ext = imageExt(name, req.headers.get("content-type") || "");
  if (!ext) return fail("only image uploads are allowed here (png, jpg, gif, webp, svg)");

  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length === 0) return fail("The file is empty.");
  if (bytes.length > MAX_IMAGE_BYTES) return fail("A picture can have 10 MB at most.", 413);
  if (ext === "svg" && bytes.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);

  // An unknown project id is dropped, not refused: the paste must not fail because a tab was stale. The answer says so (`projectId`).
  const wanted = q.get("project");
  const projectId = wanted && (await (await getStore()).getProjectInfo(wanted)) ? wanted : null;
  const a = await saveAttachment({
    bytes, ext, name, projectId,
    source: q.get("source") ?? (p.kind === "token" ? "api" : "paste"),
    uploadedBy: p.name,
  });
  publish({ area: "attachments", action: "create", projectId, entityId: a.id, by: p.name });
  return json({ url: attachmentUrl(a.id), id: a.id, projectId }, 201);
}
