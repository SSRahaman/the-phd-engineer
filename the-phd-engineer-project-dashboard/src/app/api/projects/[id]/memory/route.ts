import { getStore } from "@/lib/store";
import { recordActivity } from "@/lib/activity";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's cloud-memory notes. `?trash=1` returns the REMOVED (revivable) ones. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const trash = new URL(req.url).searchParams.get("trash") === "1";
  return json(await (trash ? store.listDeletedMemory(id) : store.listMemory(id, new URL(req.url).searchParams.get("app"))));
}

/** Add a memory note. Body: { content, author? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ content?: string; author?: string; app?: string }>(req);
  if (!b.content) return fail("content is required");
  const actor = (b.author || (req.headers.get("authorization") ? "ai" : "you")).slice(0, 80);
  const m = await (await getStore()).addMemory({ projectId: id, content: b.content.slice(0, 20000), author: actor, appRef: b.app ?? null });
  recordActivity({ actor, action: `${actor === "ai" ? "Claude" : "You"} updated project memory`, kind: "memory", projectId: id });
  return json(m, 201);
}
