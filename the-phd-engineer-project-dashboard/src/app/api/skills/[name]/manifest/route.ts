import { caller, json } from "@/lib/api";
import { ETAG_HEADERS, intParam, notModified, skillRoute, viewerFor } from "@/lib/skills/http";
import { skillManifest } from "@/lib/skills/read";

type Ctx = { params: Promise<{ name: string }> };

/**
 * GET /api/skills/{name}/manifest?seq= — the file list of a version, with its digest as the ETag.
 * A device that already holds this digest sends `If-None-Match` and gets 304: nothing to update.
 */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const m = await skillManifest((await ctx.params).name, intParam(new URL(req.url), "seq", 1), viewerFor(p, req));
    const etag = `"${m.digest}"`;
    if (notModified(req, etag)) return new Response(null, { status: 304, headers: { ...ETAG_HEADERS, etag } });
    const res = json(m);
    res.headers.set("etag", etag);
    res.headers.set("cache-control", ETAG_HEADERS["cache-control"]);
    return res;
  });
}
