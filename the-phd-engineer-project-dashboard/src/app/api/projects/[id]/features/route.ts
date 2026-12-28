import { getStore } from "@/lib/store";
import { featuresView, saveFeatureDocs, type FeatureDoc } from "@/lib/featuresView";
import { json, fail, guard, readJson, withBody } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The enriched Features view.
 *   GET  → per feature: dirs, last-updated (git), open cards, and the AI's purpose/use-cases.
 *   PUT  → the AI stores that prose. Body: `{ docs: { <tag>: { purpose?, useCases?, navigation? } } }`.
 * Both take `?app=` to scope to one app of a Frappe bench — and the prose is stored per app, so
 * writing one app's features can never overwrite another's.
 * The deterministic half (dirs, dates, open work) is always present; the prose fills in when the
 * AI writes it — this app calls no LLM of its own, Claude authors it over the API.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const p = await (await getStore()).getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  // `?app=` scopes the view to one app of a Frappe bench, like docs / assets / notes / tasks.
  const app = new URL(req.url).searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  return json({ features: await featuresView(p, app) });
}

export const PUT = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const b = await readJson<{ docs?: Record<string, FeatureDoc> }>(req);
  if (!b.docs || typeof b.docs !== "object") return fail("docs (a { tag: { purpose, useCases, navigation } } map) is required");
  // Trim to keep a runaway payload out of the object store.
  const clean: Record<string, FeatureDoc> = {};
  for (const [tag, d] of Object.entries(b.docs).slice(0, 200)) {
    clean[tag.slice(0, 80)] = {
      purpose: typeof d.purpose === "string" ? d.purpose.slice(0, 4000) : undefined,
      useCases: Array.isArray(d.useCases) ? d.useCases.slice(0, 20).map((u) => String(u).slice(0, 400)) : undefined,
      navigation: typeof d.navigation === "string" ? d.navigation.slice(0, 2000) : undefined,
    };
  }
  // Notes for a project that is gone would stay for ever (#card1563).
  if (!(await (await getStore()).getProjectInfo(id))) return fail("project not found", 404);
  return json({ docs: await saveFeatureDocs(id, clean, app) });
}
