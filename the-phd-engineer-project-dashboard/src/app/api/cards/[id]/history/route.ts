import { getStore } from "@/lib/store";
import { json } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** A card's lifecycle trail — column shifts (with purpose/remarks) + UAT feedback, newest first. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json({ moves: await (await getStore()).listCardMoves(id) });
}
