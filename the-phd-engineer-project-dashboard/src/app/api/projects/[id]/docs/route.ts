import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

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

/** Create an authored doc. Body: { kind, title, content(markdown) }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ kind?: string; title?: string; content?: string; app?: string }>(req);
  if (!b.title) return fail("title is required");
  if (b.content && b.content.length > 100000) return fail("Split the page into shorter sections.",413);
  const kind = b.kind === "user" ? "user" : "dev";
  const doc = await (await getStore()).createDoc({ projectId: id, kind, title: b.title.slice(0, 200), content: (b.content || "").slice(0, 100000), appRef: b.app ?? null });
  return json(doc, 201);
}
