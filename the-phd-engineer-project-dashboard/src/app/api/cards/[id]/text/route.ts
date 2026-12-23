import { getStore } from "@/lib/store";
import { fail, json } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A card's description, for the panel that opens it: `{ title, content, updatedAt }`.
 * >>> WHY not `GET /api/cards/{id}`: that one brings the whole mission for Claude, about 70 database reads. This is one.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const card = await (await getStore()).getCard(id);
  return card ? json({ title: card.title, content: card.body ?? "", updatedAt: card.updatedAt }) : fail("card not found", 404);
}
