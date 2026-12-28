import { entriesOf, scopeOf, wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { json, fail, guard, projectGone, notText, readJson, withBody, tooLong } from "@/lib/api";
import { sopInForce } from "@/lib/projectSop";
import { SOP_MAX_TEXT } from "@/lib/store/types";

type Ctx = { params: Promise<{ id: string }> };

/**
 * List a project's SOP steps (the read-before-touching-code checklist). `?app=` lists the steps one
 * app of a bench adds; with `&all=1` the bench's steps come first, as Claude must follow them.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams, app = q.get("app"), store = await getStore();
  const scope = await scopeOf(store, id, app);
  return json(q.get("all") === "1" ? (await sopInForce(store, scope)).all : await entriesOf(scope, (of) => store.listSop(id, of)));
}

/** Add a numbered SOP step. Body: { text, dirRef?, skillRef? }. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ text?: string; dirRef?: string; skillRef?: string; app?: string }>(req, { text: 1, dirRef: 1, skillRef: 1, app: 1 });
  const wrong = notText(b, "dirRef", "skillRef", "app"); if (wrong) return wrong;
  if (typeof b.text !== "string" || !b.text.trim()) return fail("text is required");
  const long = tooLong("The step", b.text, SOP_MAX_TEXT) ?? tooLong("The folder", b.dirRef, 1000) ?? tooLong("The name of the skill", b.skillRef, 200) ?? await wrongApp(id, b.app); if (long) return long;
  const step = await (await getStore()).addSopStep({ projectId: id, text: b.text, dirRef: b.dirRef ?? null, skillRef: b.skillRef ?? null, appRef: b.app ?? null });
  return json(step, 201);
}
