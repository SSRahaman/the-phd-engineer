import { getStore } from "@/lib/store";
import { recordActivity } from "@/lib/activity";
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
  const actor = (b.author || (req.headers.get("authorization") ? "ai" : "you")).slice(0, 80);
  const m = await (await getStore()).addMemory({ projectId: id, content: b.content.slice(0, 20000), author: actor });
  recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} updated project memory`, kind: "memory", projectId: id });
  return json(m, 201);
}
