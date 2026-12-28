import { getStore } from "@/lib/store";
import { driveFileName } from "@/lib/fileName";
import { driveKey, holds, storeFile } from "@/lib/storeFile";
import { MAX_SVG_BYTES, SVG_TOO_LARGE, sanitizeSvg } from "@/lib/sanitize";
import { SVG, typeForName } from "@/lib/contentType";
import { MAX_UPLOAD_BODY, sizeLabel } from "@/lib/auth/policy";
import { tell } from "@/lib/live";
import { doneBy, json, fail, guard, intoFolder, wrongQuery, notOneOf } from "@/lib/api";
import type { DriveNode } from "@/lib/store/types";
import { readPrincipal } from "@/lib/auth/principal";
import { withAdders } from "@/lib/whoDidIt";

/**
 * Upload a file into Drive. Raw body = bytes; `?parent=&name=`. SVGs sanitized.
 * When the folder has a file of that name, this is its new version: it keeps its id, and what it held goes to the Bin
 * (`replaced` in the answer). `taken=both` leaves it alone and stores this one under the next free name.
 * >>> RESTRICTION: the stored type comes from the name's extension only (lib/contentType) — the
 * request's Content-Type is never stored, or a caller could save `text/html` and have it served as a
 * page on this origin. The SVG scrub runs exactly when that stored type is SVG: a header that only
 * CLAIMS SVG on a .png used to send the PNG through a UTF-8 round trip and corrupt it, and a name
 * with no known type is stored as an octet-stream download, which nothing renders.
 * >>> RESTRICTION: the size limit is the request limit the proxy already enforces (lib/auth/policy):
 * a separate, larger number here could never be reached and only misled the reader. An SVG is
 * refused over 2 MB before it is scrubbed.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const url = new URL(req.url), taken = url.searchParams.get("taken") ?? undefined;
  // `Both` replaced the file that was to stay beside the new one. An empty parent is the top of the Drive.
  const strange = wrongQuery(req, "parent=", "name", "taken") ?? notOneOf("taken", taken, ["both", "replace"]); if (strange) return strange;
  const parentId = url.searchParams.get("parent") || null;
  const asked = driveFileName(url.searchParams.get("name") || ""), both = taken === "both";

  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0) return fail("The file is empty.");
  if (buf.length > MAX_UPLOAD_BODY) return fail(`The file is larger than ${sizeLabel(MAX_UPLOAD_BODY)}, the most the Drive takes in one upload.`, 413);

  const contentType = typeForName(asked);
  if (contentType === SVG && buf.length > MAX_SVG_BYTES) return fail(SVG_TOO_LARGE, 413);
  const data: Buffer | string = contentType === SVG ? sanitizeSvg(buf.toString("utf8")) : buf;

  const { by, personId } = doneBy(req), store = await getStore(), there = both ? null : await store.findDriveFile(parentId, asked);
  // A file that was there stays the file of whoever added it.
  const answer = async (node: DriveNode) => json((await withAdders(readPrincipal(req), [node]))[0], 201);
  if (there && await holds(there.objectKey, data)) return answer(Object.assign(there, { replaced: false }));
  const node = await intoFolder(async () => {
    const name = both ? await store.freeDriveName(parentId, asked) : asked, key = driveKey();
    return storeFile(key, data, contentType, () => store.upsertDriveFile({ parentId, name, key, contentType, size: buf.length, addedBy: by, personId }));
  });
  if (node instanceof Response) return node;
  tell({ by, text: `uploaded ${node!.name} to Drive`, area: "drive" });
  return answer(node!);
}
