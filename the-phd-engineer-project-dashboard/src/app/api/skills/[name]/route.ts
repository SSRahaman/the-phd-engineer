import { caller, json, readJson } from "@/lib/api";
import { intParam, ownerCaller, skillRoute, viewerFor, whoOf } from "@/lib/skills/http";
import { deleteSkill, patchSkill, skillDetail } from "@/lib/skills/service";

type Ctx = { params: Promise<{ name: string }> };

/** GET /api/skills/{name}?seq= — one skill: its versions, files, SKILL.md and where it is installed. */
export async function GET(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await caller(req, "read");
    if (p instanceof Response) return p;
    return json(await skillDetail((await ctx.params).name, intParam(new URL(req.url), "seq", 1), viewerFor(p, req)));
  });
}

/** PATCH /api/skills/{name} — { tags?, autoInstall? }. A person's settings. */
export async function PATCH(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await ownerCaller(req);
    if (p instanceof Response) return p;
    const body = await readJson<{ tags?: unknown; autoInstall?: unknown }>(req, { tags: 1, autoInstall: 1 });
    return json(await patchSkill((await ctx.params).name, { tags: body?.tags, autoInstall: body?.autoInstall }, whoOf(p)));
  });
}

/** DELETE /api/skills/{name} — gone from every list and tool at once; restorable for 30 days. */
export async function DELETE(req: Request, ctx: Ctx) {
  return skillRoute(async () => {
    const p = await ownerCaller(req);
    if (p instanceof Response) return p;
    await deleteSkill((await ctx.params).name, whoOf(p));
    return json({ ok: true });
  });
}
