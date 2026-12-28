import { getStore } from "@/lib/store";
import { assetFolder } from "@/lib/assetKey";
import { json, fail, guard, projectGone, notText, readJson, withBody, tooLong } from "@/lib/api";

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
  const b = await readJson<{ path?: string }>(req, { path: 1 });
  const wrong = notText(b, "path"); if (wrong) return wrong;
  const long = tooLong("The folder name", b.path, 120); if (long) return long;
  const path = assetFolder(b.path || "");
  if (!path) return fail("Give the folder a name with letters or digits. Nothing was saved.");
  return json(await (await getStore()).createFolder({ projectId: id, path }), 201);
}
