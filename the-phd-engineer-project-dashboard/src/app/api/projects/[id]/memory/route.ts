import { getStore } from "@/lib/store";
import { tell } from "@/lib/live";
import { json, fail, guard, projectGone, notText, readJson, actorOf } from "@/lib/api";
import { entriesOf, newestFirst, scopeOf } from "@/lib/appScope";
import { memoryInForce } from "@/lib/projectMemory";

type Ctx = { params: Promise<{ id: string }> };

/**
 * List a project's cloud-memory notes. `?trash=1` returns the REMOVED (revivable) ones. `?app=` lists
 * the notes of one app of a bench; with `&all=1` the bench's notes follow them, as Claude must know both.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const q = new URL(req.url).searchParams, app = q.get("app");
  if (q.get("trash") === "1") return json(await store.listDeletedMemory(id));
  const scope = await scopeOf(store, id, app);
  if (q.get("all") !== "1") return json(await entriesOf(scope, (of) => store.listMemory(id, of), newestFirst));
  const { own, shared } = await memoryInForce(store, scope);
  return json([...own, ...shared]);
}

/** Add a memory note. Body: { content, author? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ content?: string; author?: string; app?: string }>(req);
  const wrong = notText(b, "content", "author", "app"); if (wrong) return wrong;
  if (!b.content) return fail("content is required");
  const actor = (b.author || actorOf(req)).slice(0, 80);
  const m = await (await getStore()).addMemory({ projectId: id, content: b.content.slice(0, 20000), author: actor, appRef: b.app ?? null });
  tell({ by: actor, text: `${actor === "ai" ? "Claude" : "You"} updated project memory`, area: "memory", projectId: id });
  return json(m, 201);
}
