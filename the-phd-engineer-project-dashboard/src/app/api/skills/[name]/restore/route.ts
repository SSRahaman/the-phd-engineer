import { json } from "@/lib/api";
import { personCaller, skillRoute, whoOf } from "@/lib/skills/http";
import { restoreSkill } from "@/lib/skills/service";

type Ctx = { params: Promise<{ name: string }> };

/** POST /api/skills/{name}/restore — bring back a skill deleted in the last 30 days. A person's decision. */
export async function POST(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await personCaller(req);
    if (p instanceof Response) return p;
    return json(await restoreSkill((await ctx.params).name, whoOf(p)));
  });
}
