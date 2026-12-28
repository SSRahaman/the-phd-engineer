import { getStore } from "@/lib/store";
import { json, fail, guard, projectGone, notText, readJson, savedSince, unlessDeleted, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** List a project's custom (version-specific) cheatsheets. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listCheatsheets(id));
}

/**
 * Upsert a library's custom cheatsheet. Body: { library, content(markdown), version?, was? }. `was` is the custom
 * one the edit began from, or "" for none: 409, and nothing saved, when there is another one by now.
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ library?: string; content?: string; version?: string; was?: string }>(req);
  const wrong = notText(b, "library", "content", "version"); if (wrong) return wrong;
  if (!b.library?.trim() || !b.content?.trim()) return fail("library and content are required");
  const store = await getStore(), library = b.library.slice(0, 120), content = b.content.slice(0, 40000);
  if (b.was !== undefined && savedSince(b.was, (await store.getCheatsheet(id, library))?.content ?? "", content)) return fail("This cheatsheet has changed. Keep your text and open the latest version.", 409);
  const cs = await unlessDeleted(() => store.setCheatsheet({ projectId: id, library, content, version: b.version ?? null }));
  return cs instanceof Response ? cs : json(cs, 201);
}
