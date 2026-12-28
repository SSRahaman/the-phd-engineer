import { getStore } from "@/lib/store";
import { wrongApp } from "@/lib/appScope";
import { featuresView, notShown, saveFeatureDocs, type FeatureDoc } from "@/lib/featuresView";
import { json, fail, guard, readJson, withBody, notText, tooLong, tooMany, wrongQuery } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };
const FIELDS = ["purpose", "useCases", "navigation"];

/**
 * The enriched Features view.
 *   GET  → per feature: dirs, last-updated (git), open cards, and the AI's purpose/use-cases.
 *   PUT  → the AI stores that prose. Body: `{ docs: { <tag>: { purpose?, useCases?, navigation? } } }`. What is left out stays, and
 *          null takes it away. `notShown` in the answer: the tags that no feature has, whose descriptions no page shows.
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
  const strange = wrongQuery(req, "app") ?? await wrongApp(id, app); if (strange) return strange;
  const b = await readJson<{ docs?: Record<string, FeatureDoc> }>(req, { docs: 1 });
  if (!b.docs || typeof b.docs !== "object" || Array.isArray(b.docs)) return fail("docs (a { tag: { purpose, useCases, navigation } } map) is required");
  const many = tooMany("features", Object.keys(b.docs).length, 200); if (many) return many;
  const docs: Record<string, FeatureDoc> = {};
  for (const [tag, doc] of Object.entries(b.docs)) {
    // An object takes this name for its prototype: the description was gone, and the answer did not say so.
    if (tag === "__proto__") return fail('A feature cannot be called "__proto__". Nothing was saved.');
    const of = `of the feature "${tag.slice(0, 80)}"`;
    const odd = !doc || typeof doc !== "object" || Array.isArray(doc) ? null : Object.keys(doc).filter((key) => !FIELDS.includes(key));
    if (!odd || odd.length) return fail(`The description ${of} takes ${FIELDS.join(", ")}${odd?.length ? `, and not ${odd.join(", ").slice(0, 80)}` : ""}. Nothing was saved.`);
    const { purpose, useCases, navigation } = doc;
    if (useCases != null && (!Array.isArray(useCases) || useCases.some((u) => typeof u !== "string"))) return fail(`useCases ${of} must be a list of texts. Nothing was saved.`);
    const wrong = notText({ purpose, navigation }, "purpose", "navigation") ?? tooLong("The name of the feature", tag, 80)
      ?? tooLong(`The purpose ${of}`, purpose, 4000) ?? tooLong(`The navigation ${of}`, navigation, 2000)
      ?? tooMany(`use cases ${of}`, useCases?.length ?? 0, 20) ?? useCases?.map((u) => tooLong(`A use case ${of}`, u, 400)).find(Boolean);
    if (wrong) return wrong;
    // Only what was sent, and null takes a field away.
    docs[tag] = Object.fromEntries(Object.entries(doc).map(([key, value]) => [key, value ?? undefined]));
  }
  // Notes for a project that is gone would stay for ever (#card1563).
  const p = await (await getStore()).getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  const hidden = await notShown(p, Object.keys(docs), app);
  return json({ docs: await saveFeatureDocs(id, docs, app), ...(hidden.length ? { notShown: hidden } : {}) });
}
