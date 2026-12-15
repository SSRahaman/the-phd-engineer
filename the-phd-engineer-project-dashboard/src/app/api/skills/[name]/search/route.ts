import { caller, json } from "@/lib/api";
import { intParam, skillRoute, viewerFor } from "@/lib/skills/http";
import { searchSkill } from "@/lib/skills/read";

type Ctx = { params: Promise<{ name: string }> };

/** GET /api/skills/{name}/search?q=&glob=&seq= — which files and lines mention something (plain text, 50 hits). */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const url = new URL(req.url);
    return json(await searchSkill((await ctx.params).name, { q: url.searchParams.get("q"), glob: url.searchParams.get("glob"), seq: intParam(url, "seq", 1) }, viewerFor(p, req)));
  });
}
