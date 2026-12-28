import { getStore } from "@/lib/store";
import { tell } from "@/lib/live";
import { json, fail, guard, personOf, projectGone, readJson, actorOf, notText, withBody, tooLong } from "@/lib/api";
import { entriesOf, newestFirst, scopeOf, wrongApp } from "@/lib/appScope";
import { memoryInForce } from "@/lib/projectMemory";
import type { MemoryEntry } from "@/lib/store/types";
import { readPrincipal } from "@/lib/auth/principal";
import { withNames } from "@/lib/whoDidIt";

type Ctx = { params: Promise<{ id: string }> };

/**
 * List a project's cloud-memory notes. `?trash=1` returns the REMOVED (revivable) ones. `?app=` lists
 * the notes of one app of a bench; with `&all=1` the bench's notes follow them, as Claude must know both.
 * `person` names who wrote a note when that is not the reader.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  const q = new URL(req.url).searchParams, app = q.get("app");
  const answer = async (notes: MemoryEntry[]) => json(await withNames(readPrincipal(req), notes, (m) => [m.author, m.createdAt]));
  if (q.get("trash") === "1") return answer(await store.listDeletedMemory(id));
  const scope = await scopeOf(store, id, app);
  if (q.get("all") !== "1") return answer(await entriesOf(scope, (of) => store.listMemory(id, of), newestFirst));
  const { own, shared } = await memoryInForce(store, scope);
  return answer([...own, ...shared]);
}

/** Add a memory note. Body: { content, author? }. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ content?: string; author?: string; app?: string }>(req, { content: 1, author: 1, app: 1 });
  const wrong = notText(b, "content", "author", "app"); if (wrong) return wrong;
  if (!b.content?.trim()) return fail("content is required");
  const actor = b.author?.trim() || actorOf(req);
  const long = tooLong("The entry", b.content, 20_000) ?? tooLong("The name of the author", actor, 80) ?? await wrongApp(id, b.app); if (long) return long;
  const m = await (await getStore()).addMemory({ projectId: id, content: b.content, author: actor, personId: personOf(req), appRef: b.app ?? null });
  tell({ by: actor, text: `${actor === "ai" ? "Claude" : "You"} updated project memory`, area: "memory", projectId: id });
  return json(m, 201);
}
