import { entriesOf, scopeOf, wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { json, fail, guard, projectGone, notOneOf, notText, readJson, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const STATUS = ["planned", "in_progress", "done"] as const;

/** List a project's roadmap / planning / upcoming items. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  return json(await entriesOf(await scopeOf(store, id, new URL(req.url).searchParams.get("app")), (app) => store.listRoadmap(id, app)));
}

/** Add a roadmap item. Body: { title, detail?, status? }. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ title?: string; detail?: string; status?: string; app?: string }>(req, { title: 1, detail: 1, status: 1, app: 1 });
  const wrong = notText(b, "title", "detail", "app"); if (wrong) return wrong;
  if (!b.title?.trim()) return fail("title is required");
  // As much as a page of the documentation has: a whole plan is written here, and it had no limit before (#card1797).
  const long = tooLong("The title", b.title, 300) ?? tooLong("The detail", b.detail, 100_000) ?? await wrongApp(id, b.app); if (long) return long;
  const status = (b.status || "planned") as typeof STATUS[number];
  const strange = notOneOf("status", status, STATUS); if (strange) return strange;
  const r = await (await getStore()).addRoadmapItem({ projectId: id, title: b.title, detail: b.detail ?? null, status, appRef: b.app ?? null });
  return json(r, 201);
}
