import { getStore } from "@/lib/store";
import { doneBy, json, fail, guard, readJson, withBody, tooLong, notText, wrongQuery } from "@/lib/api";
import { isStaleDoc } from "@/lib/store/rows";
import { removePage } from "@/lib/docs/projectSync";

type Ctx = { params: Promise<{ id: string }> };
const conflict = () => fail("This page has changed. Keep your edits and reopen the latest version.",409);

async function edit(req: Request, ctx: Ctx, remove: boolean) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const doc = await store.getDoc(id);
  if (!doc) return fail(remove ? "There is no such page. Nothing was deleted." : "Page not found",404);
  try {
    if (remove) {
      const base = new URL(req.url).searchParams.get("base"), strange = wrongQuery(req, "base"); if (strange) return strange;
      if (base !== null && base !== doc.updatedAt) return conflict();
      await removePage(doc, doc.updatedAt, doneBy(req));
      return json({ok:true});
    }
    if (doc.imageHash) return fail("Replace the screenshot from your Git checkout.");
    const b = await readJson<{base?: string; title?: string; content?: string; kind?: unknown; app?: unknown}>(req, { base: 1, title: 1, content: 1, kind: 1, app: 1 });
    const wrong = notText(b, "title", "content", "base"); if (wrong) return wrong;
    if ((b.kind !== undefined && b.kind !== doc.kind) || (b.app !== undefined && (b.app || null) !== doc.appRef)) return fail("A page keeps its kind and its app. Add a new page of that kind or for that app instead. Nothing was saved.");
    const patch: { title?: string; content?: string } = {};
    if (typeof b.title === "string") {
      if (!b.title.trim()) return fail("title cannot be empty");
      const long = tooLong("The title", b.title, 200); if (long) return long;
      patch.title = b.title;
    }
    if (typeof b.content === "string") {
      const long = tooLong("The page", b.content, 100_000, "Split it into shorter pages."); if (long) return long;
      patch.content = b.content;
    }
    if (b.base !== undefined && b.base !== doc.updatedAt) {
      // A save whose answer was lost is sent again. What is there already is no conflict.
      return (patch.title ?? doc.title) === doc.title && (patch.content ?? doc.content) === doc.content ? json(doc) : conflict();
    }
    const saved = await store.updateDoc(id, patch, doc.updatedAt);
    return saved ? json(saved) : fail("Page not found",404);
  } catch (e) {
    if (isStaleDoc(e)) return conflict();
    throw e;
  }
}
/** One page with its text. */
export async function GET(_req: Request, ctx: Ctx) {
  const doc = await (await getStore()).getDoc((await ctx.params).id);
  return doc ? json(doc) : fail("Page not found",404);
}
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req,ctx,false));
export const DELETE = (req: Request, ctx: Ctx) => edit(req,ctx,true);
