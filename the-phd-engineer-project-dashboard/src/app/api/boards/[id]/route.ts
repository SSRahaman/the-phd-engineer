import { getStore } from "@/lib/store";
import { json, fail, guard } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Get a board with its columns + cards. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const board = await (await getStore()).getBoard(id);
  return board ? json(board) : fail("board not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteBoard(id);
  return json({ ok: true });
}
