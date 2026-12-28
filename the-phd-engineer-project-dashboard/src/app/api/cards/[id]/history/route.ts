import { getStore } from "@/lib/store";
import { json } from "@/lib/api";
import { readPrincipal } from "@/lib/auth/principal";
import { withNames } from "@/lib/whoDidIt";

type Ctx = { params: Promise<{ id: string }> };

/** A card's lifecycle trail — column shifts (with purpose/remarks) + UAT feedback, newest first. `person` names who did it when that is not the reader. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json({ moves: await withNames(readPrincipal(req), await (await getStore()).listCardMoves(id), (m) => [m.by, m.createdAt]) });
}
