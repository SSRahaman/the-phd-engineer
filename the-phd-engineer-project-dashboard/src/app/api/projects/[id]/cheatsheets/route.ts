import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's custom (version-specific) cheatsheets. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listCheatsheets(id));
}

/** Upsert a library's custom cheatsheet. Body: { library, content(markdown), version? }. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ library?: string; content?: string; version?: string }>(req);
  if (!b.library || !b.content) return fail("library and content are required");
  const cs = await (await getStore()).setCheatsheet({ projectId: id, library: b.library.slice(0, 120), content: b.content.slice(0, 40000), version: b.version ?? null });
  return json(cs, 201);
}
