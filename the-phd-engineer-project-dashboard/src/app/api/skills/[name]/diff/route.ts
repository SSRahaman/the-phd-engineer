import { caller, json } from "@/lib/api";
import { intParam, skillRoute, viewerFor } from "@/lib/skills/http";
import { skillDiff } from "@/lib/skills/read";

type Ctx = { params: Promise<{ name: string }> };

/** GET /api/skills/{name}/diff?from=&to= — the paths added, changed and removed between two versions. */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    const url = new URL(req.url);
    return json(await skillDiff((await ctx.params).name, intParam(url, "from", 1), intParam(url, "to", 1), viewerFor(p, req)));
  });
}
