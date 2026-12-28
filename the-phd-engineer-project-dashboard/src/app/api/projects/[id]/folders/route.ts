import { getStore } from "@/lib/store";
import { assetFolder } from "@/lib/assetKey";
import { json, fail, guard, projectGone, notText, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's asset folders. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listFolders(id));
}

/** Create a folder. Body: { path }. */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ path?: string }>(req);
  const wrong = notText(b, "path"); if (wrong) return wrong;
  const path = assetFolder((b.path || "").slice(0, 120));
  if (!path) return fail("a folder name is required (letters, numbers, - _ /)");
  return json(await (await getStore()).createFolder({ projectId: id, path }), 201);
}
