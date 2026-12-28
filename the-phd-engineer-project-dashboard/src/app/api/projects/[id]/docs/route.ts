import { wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { isTaken } from "@/lib/store/rows";
import { json, fail, guard, projectGone, notText, readJson, withBody, tooLong, wrongId } from "@/lib/api";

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

/** Create an authored doc. Body: { kind, title, content(markdown), app?, id? }. `id`: see `wrongId`. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ kind?: string; title?: string; content?: string; app?: string; id?: string }>(req, { kind: 1, title: 1, content: 1, app: 1, id: 1 });
  const wrong = notText(b, "title", "content", "app") ?? wrongId(b.id); if (wrong) return wrong;
  if (!b.title?.trim()) return fail("title is required");
  const long = tooLong("The title", b.title, 200) ?? tooLong("The page", b.content, 100_000, "Split it into shorter pages.") ?? await wrongApp(id, b.app); if (long) return long;
  const kind = b.kind ?? "dev";
  if (kind !== "user" && kind !== "dev") return fail("kind must be dev or user. Nothing was saved.");
  const store = await getStore(), chosen = b.id ?? undefined, { title } = b, content = b.content ?? "";
  try {
    return json(await store.createDoc({ syncId: chosen, projectId: id, kind, title, content, appRef: b.app ?? null }), 201);
  } catch (e) {
    if (!chosen || !isTaken(e)) throw e;
    const made = await store.getDoc(chosen);
    return made?.projectId === id && made.title === title && made.content === content ? json(made)
      : fail("This page was saved before, with other words. Keep your text and open the page.", 409);
  }
}
