import { caller } from "@/lib/api";
import { fileHeaders, OCTET } from "@/lib/contentType";
import { ETAG_HEADERS, intParam, notModified, skillRoute, viewerFor } from "@/lib/skills/http";
import { skillPackage } from "@/lib/skills/read";

type Ctx = { params: Promise<{ name: string }> };

/**
 * GET /api/skills/{name}/package.zip?seq= — the whole skill as one .zip, its folder at the top:
 * the file claude.ai's "Upload skill" takes. Skills over 100 MB answer 413 with the CLI command.
 */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const pkg = await skillPackage((await ctx.params).name, intParam(new URL(req.url), "seq", 1), viewerFor(p, req));
    const etag = `"${pkg.digest}"`;
    if (notModified(req, etag)) return new Response(null, { status: 304, headers: { etag, "cache-control": ETAG_HEADERS["cache-control"] } });
    return new Response(new Uint8Array(pkg.bytes), {
      headers: { ...fileHeaders(OCTET, { name: pkg.filename, cache: ETAG_HEADERS["cache-control"], download: true }), etag, "content-length": String(pkg.bytes.length) },
    });
  });
}
