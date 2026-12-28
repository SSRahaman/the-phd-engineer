import { caller, json, readJson } from "@/lib/api";
import { intParam, skillRoute, viewerFor, whoFor } from "@/lib/skills/http";
import { putText } from "@/lib/skills/ingest";
import { readSkillText } from "@/lib/skills/read";

type Ctx = { params: Promise<{ name: string }> };

/**
 * GET /api/skills/{name}/text?path=&seq=&startLine=&lines=&offset= — part of one text file.
 * At most 2,000 lines or 60,000 characters come back; `nextOffset` says where to carry on.
 */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const url = new URL(req.url);
    return json(await readSkillText((await ctx.params).name, url.searchParams.get("path"), {
      seq: intParam(url, "seq", 1), startLine: intParam(url, "startLine", 1), lines: intParam(url, "lines", 1), offset: intParam(url, "offset"),
    }, viewerFor(p, req)));
  });
}

/**
 * PUT /api/skills/{name}/text — { files: [{ path, content }], remove?, note?, mode? }.
 * Text files only. A token's change, and a team member's, always waits for the owner.
 */
export async function PUT(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    return json(await putText((await ctx.params).name, await readJson(req, { files: 1, remove: 1, note: 1, mode: 1 }), whoFor(p, req)));
  });
}
