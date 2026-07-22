import { getStore } from "@/lib/store";
import { json, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Revoke (permanently delete) an API key. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).revokeApiKey(id);
  return json({ ok: true });
}
