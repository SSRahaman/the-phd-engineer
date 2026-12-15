import { caller, json } from "@/lib/api";
import { ownerKey, skillRoute } from "@/lib/skills/http";
import { cancelUpload } from "@/lib/skills/uploads";

type Ctx = { params: Promise<{ id: string }> };

/** DELETE /api/skills/uploads/{id} — give up an upload; what it staged is removed. */
export async function DELETE(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "write");
    if (p instanceof Response) return p;
    await cancelUpload((await ctx.params).id, ownerKey(p));
    return json({ ok: true });
  });
}
