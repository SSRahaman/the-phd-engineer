import { listResources, addCustom, syncSkill, skillPresent, skillDir } from "@/lib/resources";
import { json, fail, guard, readJson } from "@/lib/api";
import { recordActivity } from "@/lib/activity";

/**
 * The cloud-product knowledge base: every product (Google's catalog + ones the user
 * added) and whether it has use-case notes yet.
 *
 * Claude reads this (phd_resources) BEFORE proposing a deployment, so its advice
 * follows how THIS team uses each product — including the "when NOT to use" notes a
 * vendor page will never carry.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const onlyDocumented = url.searchParams.get("documented") === "1";

  let items = await listResources();
  if (q) items = items.filter((r) => r.name.toLowerCase().includes(q) || r.code.includes(q));
  if (onlyDocumented) items = items.filter((r) => r.hasDoc);

  return json({
    items,
    counts: { total: items.length, documented: items.filter((r) => r.hasDoc).length },
    skill: { dir: skillDir(), present: await skillPresent() },
  });
}

/** Add a product the built-in catalog doesn't have. Body: { name, vendor? } */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ name?: string; vendor?: string }>(req);
  if (!b.name) return fail("name is required");
  try {
    const rec = await addCustom(b.name, b.vendor);
    recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: `added cloud product "${rec.name}"`, kind: "resource" });
    return json(rec, 201);
  } catch (e) { return fail((e as Error).message); }
}

/** Force a rewrite of the skill reference (normally automatic on every save). */
export async function PUT(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  try { return json(await syncSkill()); }
  catch (e) { return fail(`could not write to the skill folder: ${(e as Error).message}`); }
}
