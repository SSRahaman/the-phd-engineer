import { json } from "@/lib/api";
import { personCaller, skillRoute, whoOf } from "@/lib/skills/http";
import { publishAll } from "@/lib/skills/service";

/**
 * POST /api/skills/publish-all — "Update all": publish every waiting version in one click.
 * A version that needs a look (it pre-approves tools, defines hooks, runs a command on load or
 * may hold a secret) is NOT published here; it comes back in `needsReview`.
 */
export async function POST(req: Request) {
  return skillRoute(async () => {
    const p = await personCaller(req);
    if (p instanceof Response) return p;
    return json(await publishAll(whoOf(p)));
  });
}
