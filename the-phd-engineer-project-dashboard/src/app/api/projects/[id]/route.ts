import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** Full project (metadata + indexed tech/tree/features). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProject(id);
  return p ? json(p) : fail("project not found", 404);
}

/** Update editable metadata. Body: subset of { name, rootPath, description, githubUrl, gitlabUrl, homepage, setupGuide }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<Record<string, string>>(req);
  const patch: Record<string, string | null> = {};
  for (const k of ["name", "rootPath", "description", "githubUrl", "gitlabUrl", "homepage", "setupGuide", "aiPhilosophy", "uiPhilosophy", "brandColor"]) {
    if (b[k] !== undefined) patch[k] = b[k] === "" ? null : String(b[k]).slice(0, 20000);
  }
  try {
    const updated = await (await getStore()).updateProject(id, patch);
    return updated ? json(updated) : fail("project not found", 404);
  } catch (e) {
    if (/UNIQUE|constraint/i.test((e as Error).message)) return fail("that project name is already taken", 409);
    throw e;
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  await (await getStore()).deleteProject(id);
  return json({ ok: true });
}
