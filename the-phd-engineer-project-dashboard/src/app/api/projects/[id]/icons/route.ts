import { getStore } from "@/lib/store";
import { json, fail, guard, projectGone, notText, readJson, unlessDeleted, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const SCOPES = ["module", "section", "option"] as const;

/** List a project's icon configs (module/section/option → asset). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return json(await (await getStore()).listIconConfig(id));
}

/** Assign an icon. Body: { scope, key, assetId }. Upserts on (scope,key). */
export const POST = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<{ scope?: string; key?: string; assetId?: string }>(req, { scope: 1, key: 1, assetId: 1 });
  const wrong = notText(b, "key", "assetId"); if (wrong) return wrong;
  if (!SCOPES.includes(b.scope as typeof SCOPES[number])) return fail("scope must be module, section, or option");
  if (!b.key?.trim() || !b.assetId?.trim()) return fail("key and assetId are required");
  const long = tooLong("The key", b.key, 80) ?? tooLong("The id of the picture", b.assetId, 200); if (long) return long;
  const store = await getStore(), config = { projectId: id, scope: b.scope as typeof SCOPES[number], key: b.key, assetId: b.assetId };
  const ic = await unlessDeleted(() => store.setIconConfig(config));
  return ic instanceof Response ? ic : json(ic, 201);
}
