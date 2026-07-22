import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's asset folders. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listFolders(id));
}

/** Create a folder. Body: { path }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ path?: string }>(req);
  const path = (b.path || "").replace(/\.\./g, "").replace(/[^a-zA-Z0-9._/-]/g, "").replace(/^\/+|\/+$/g, "").slice(0, 120);
  if (!path) return fail("a folder name is required (letters, numbers, - _ /)");
  return json(await (await getStore()).createFolder({ projectId: id, path }), 201);
}
