import { getStore } from "@/lib/store";
import { isTaken } from "@/lib/store/rows";
import { chosenId, json, fail, guard, projectGone, notText, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List authored docs (optionally ?kind=dev|user). `?list=1` leaves their text out; `/api/docs/<id>` has one page's. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const query = new URL(req.url).searchParams, kind = query.get("kind"), app = query.get("app");
  const k = kind === "dev" || kind === "user" ? kind : undefined;
  const store = await getStore();
  // >>> WHY the text stays in the answer without `list`: Claude reads it there (phd_list_docs), and so
  // does a dashboard tab that was open while this version was released.
  return json(query.has("list") ? await store.listDocInfo(id, k, app) : await store.listDocs(id, k, app));
}

/** Create an authored doc. Body: { kind, title, content(markdown), app?, id? }. `id`: see `chosenId`. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ kind?: string; title?: string; content?: string; app?: string; id?: string }>(req);
  const wrong = notText(b, "title", "content", "app"); if (wrong) return wrong;
  if (!b.title?.trim()) return fail("title is required");
  if (b.content && b.content.length > 100000) return fail("Split the page into shorter sections.",413);
  const kind = b.kind === "user" ? "user" : "dev";
  const store = await getStore(), chosen = chosenId(b.id), title = b.title.slice(0, 200), content = (b.content || "").slice(0, 100000);
  try {
    return json(await store.createDoc({ syncId: chosen, projectId: id, kind, title, content, appRef: b.app ?? null }), 201);
  } catch (e) {
    if (!chosen || !isTaken(e)) throw e;
    const made = await store.getDoc(chosen);
    return made?.projectId === id && made.title === title && made.content === content ? json(made)
      : fail("This page was saved before, with other words. Keep your text and open the page.", 409);
  }
}
