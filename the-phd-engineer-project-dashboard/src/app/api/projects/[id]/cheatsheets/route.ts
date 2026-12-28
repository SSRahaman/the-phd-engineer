import { getStore } from "@/lib/store";
import { json, fail, guard, projectGone, notText, readJson, savedSince, unlessDeleted, withBody, tooLong } from "@/lib/api";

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
  const b = await readJson<{ library?: string; content?: string; version?: string; was?: string }>(req, { library: 1, content: 1, version: 1, was: 1 });
  const wrong = notText(b, "library", "content", "version", "was"); if (wrong) return wrong;
  if (!b.library?.trim() || !b.content?.trim()) return fail("library and content are required");
  // 214 is the longest name of a package on npm.
  const long = tooLong("The name", b.library, 214) ?? tooLong("The cheatsheet", b.content, 40_000) ?? tooLong("The version", b.version, 120); if (long) return long;
  const store = await getStore(), { content } = b, library = b.library.trim();      // with a blank it was another library
  // A version that is not sent stays: a script that changed the words took it away (#card1797). "" takes it away.
  const now = b.was === undefined && b.version != null ? null : await store.getCheatsheet(id, library);
  if (b.was !== undefined && savedSince(b.was, now?.content ?? "", content)) return fail("This cheatsheet has changed. Keep your text and open the latest version.", 409);
  const cs = await unlessDeleted(() => store.setCheatsheet({ projectId: id, library, content, version: (b.version ?? now?.version) || null }));
  return cs instanceof Response ? cs : json(cs, 201);
}
