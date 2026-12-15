import { caller, json } from "@/lib/api";
import { ownerKey, skillRoute, whoFor } from "@/lib/skills/http";
import { commitUpload } from "@/lib/skills/uploads";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/skills/uploads/{id}/commit — check every file that was sent and create the version.
 * A person's version is published at once unless it needs a look; a token's always waits.
 */
export async function POST(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    return json(await commitUpload((await ctx.params).id, ownerKey(p), whoFor(p, req)));
  });
}
