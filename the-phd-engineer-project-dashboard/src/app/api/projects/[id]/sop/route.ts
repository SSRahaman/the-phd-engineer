import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's SOP steps (the read-before-touching-code checklist). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listSop(id, new URL(_req.url).searchParams.get("app")));
}

/** Add a numbered SOP step. Body: { text, dirRef?, skillRef? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ text?: string; dirRef?: string; skillRef?: string; app?: string }>(req);
  if (!b.text) return fail("text is required");
  const step = await (await getStore()).addSopStep({ projectId: id, text: b.text, dirRef: b.dirRef ?? null, skillRef: b.skillRef ?? null, appRef: b.app ?? null });
  return json(step, 201);
}
