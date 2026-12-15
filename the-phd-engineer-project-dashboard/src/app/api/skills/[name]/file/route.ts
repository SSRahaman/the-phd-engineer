import { Readable } from "node:stream";
import { caller } from "@/lib/api";
import { fileHeaders, OCTET } from "@/lib/contentType";
import { isTextPath, SKILL_LIMITS, skillError } from "@/lib/skills/contract";
import { ETAG_HEADERS, intParam, notModified, skillRoute, viewerFor } from "@/lib/skills/http";
import { findFile, parseRange } from "@/lib/skills/read";
import { getObjectStore } from "@/lib/store";

type Ctx = { params: Promise<{ name: string }> };

/**
 * GET /api/skills/{name}/file?path=&seq= — one file's bytes. `Range` is honoured, so a device can
 * resume a large download and Claude can fetch a slice.
 *
 * >>> RESTRICTION: served like every stored file (lib/contentType): nosniff, the sandbox CSP and
 * ALWAYS as a download. A text file is `text/plain`; everything else is an octet-stream. Nothing
 * a skill holds — an .html, an .svg — is ever rendered as a page on this origin.
 *
 * In the cloud a file over 8 MB is answered with a redirect to a short-lived signed address, so
 * the bytes come straight from the bucket and not through the app.
 */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const url = new URL(req.url);
    const { file, key } = await findFile((await ctx.params).name, url.searchParams.get("path"), intParam(url, "seq", 1), viewerFor(p, req));
    const base = file.path.split("/").pop() || "file";
    const etag = `"${file.sha256}"`;
    const headers: Record<string, string> = {
      ...fileHeaders(isTextPath(file.path) ? "text/plain" : OCTET, { name: base, cache: ETAG_HEADERS["cache-control"], download: true }),
      etag, "accept-ranges": "bytes",
    };
    if (notModified(req, etag)) return new Response(null, { status: 304, headers: { etag, "cache-control": ETAG_HEADERS["cache-control"] } });
    if (!key) return new Response(null, { status: 200, headers: { ...headers, "content-length": "0" } });

    const range = parseRange(req.headers.get("range"), file.size);
    if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${file.size}`, "cache-control": "no-store" } });

    const store = getObjectStore();
    if (file.size > SKILL_LIMITS.directBytes) {
      const signed = await store.signedGetUrl(key, { expiresSec: SKILL_LIMITS.signedGetSeconds, filename: base }).catch(() => null);
      if (signed) return new Response(null, { status: 307, headers: { location: signed, "cache-control": "no-store" } });
    }
    const stream = await store.openRead(key, range ?? undefined);
    if (!stream) throw skillError("no_version", "A file of this skill is missing from storage. Upload the skill again.");
    const length = range ? range.end - range.start + 1 : file.size;
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range ? 206 : 200,
      headers: { ...headers, "content-length": String(length), ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${file.size}` } : {}) },
    });
  });
}
