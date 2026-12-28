import { getStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteCheatsheet(id))) return fail("There is no such cheatsheet. Nothing was deleted.", 404);
  return json({ ok: true });
}
