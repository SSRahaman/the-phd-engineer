import { getStore } from "@/lib/store";
import { json, fail } from "@/lib/api";

type Ctx = { params: Promise<{ ref: string }> };

/** Resolve a human-friendly ref (#proj7 / #task34 / #bug34) to its entity. */
export async function GET(_req: Request, ctx: Ctx) {
  const { ref } = await ctx.params;
  const hit = await (await getStore()).resolveRef(decodeURIComponent(ref));
  return hit ? json(hit) : fail(`no entity with ref #${ref.replace(/^#/, "")}`, 404);
}
