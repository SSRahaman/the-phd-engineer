import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's cloud-memory notes. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listMemory(id));
}

/** Add a memory note. Body: { content, author? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ content?: string; author?: string }>(req);
  if (!b.content) return fail("content is required");
  const m = await (await getStore()).addMemory({ projectId: id, content: b.content.slice(0, 20000), author: (b.author || "you").slice(0, 80) });
  return json(m, 201);
}
