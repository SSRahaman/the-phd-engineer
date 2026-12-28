import { listResources, addCustom, resourcesDigest } from "@/lib/resources";
import { json, fail, guard, notText, readJson, actorOf, withBody, tooLong } from "@/lib/api";
import { tell } from "@/lib/live";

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

  // The whole team's notes as one page — what Claude reads before proposing a deployment.
  if (url.searchParams.get("format") === "md") {
    return new Response(await resourcesDigest(), { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }

  let items = await listResources();
  if (q) items = items.filter((r) => r.name.toLowerCase().includes(q) || r.code.includes(q));
  if (onlyDocumented) items = items.filter((r) => r.hasDoc);

  return json({
    items,
    counts: { total: items.length, documented: items.filter((r) => r.hasDoc).length },
  });
}

/** Add a product the built-in catalog doesn't have. Body: { name, vendor? } */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  return withBody(async () => {
    const b = await readJson<{ name?: string; vendor?: string }>(req, { name: 1, vendor: 1 });
    const wrong = notText(b, "name", "vendor"); if (wrong) return wrong;
    if (!b.name) return fail("name is required");
    const long = tooLong("The name", b.name.trim(), 80); if (long) return long;
    const rec = await addCustom(b.name, b.vendor);
    tell({ by: actorOf(req), text: `added cloud product "${rec.name}"`, area: "settings" });
    return json(rec, 201);
  });
}
