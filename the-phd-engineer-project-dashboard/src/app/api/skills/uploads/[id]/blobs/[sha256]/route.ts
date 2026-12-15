import { caller, json, readBytes } from "@/lib/api";
import { SKILL_LIMITS } from "@/lib/skills/contract";
import { ownerKey, skillRoute } from "@/lib/skills/http";
import { putPart } from "@/lib/skills/uploads";

type Ctx = { params: Promise<{ id: string; sha256: string }> };

/**
 * PUT /api/skills/uploads/{id}/blobs/{sha256}?part=N — one file, or one 8 MB part of one. Raw bytes.
 * >>> RESTRICTION: at most one part (8 MB) is read, whatever the request declares.
 */
export async function PUT(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    const { id, sha256 } = await ctx.params;
    const data = await readBytes(req, SKILL_LIMITS.partBytes);
    return json(await putPart(id, ownerKey(p), sha256, new URL(req.url).searchParams.get("part"), data));
  });
}
