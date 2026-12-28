import { json, readJson } from "@/lib/api";
import { ownerCaller, seqOf, skillRoute, whoOf } from "@/lib/skills/http";
import { rejectVersion } from "@/lib/skills/service";

type Ctx = { params: Promise<{ name: string }> };

/**
 * POST /api/skills/{name}/reject { seq } — turn down a waiting version. Nothing that is published changes.
 * >>> RULE: the owner's decision. A token gets 403 `person_required`, a member 403 `owner_required`.
 */
export async function POST(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await ownerCaller(req);
    if (p instanceof Response) return p;
    return json(await rejectVersion((await ctx.params).name, seqOf(await readJson(req, { seq: 1 })), whoOf(p)));
  });
}
