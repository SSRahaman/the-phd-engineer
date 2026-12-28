import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, unlessDeleted, withBody } from "@/lib/api";

/** List abbreviations (the rich editor's `$`-menu expansions). Read is open. */
export async function GET() {
  return json(await (await getStore()).listAbbreviations());
}

/** Create/update an abbreviation. Body: { key, value }. Key is unique (upsert). */
export const POST = (req: Request) => withBody(() => save(req));
async function save(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ key?: string; value?: string }>(req);
  const wrong = notText(b, "key", "value"); if (wrong) return wrong;
  const key = (b.key || "").trim().replace(/[^A-Za-z0-9_]/g, "").slice(0, 40);
  if (!key) return fail("key is required (letters, numbers, underscore) — used as $key");
  if (!b.value?.trim()) return fail("value is required");
  const store = await getStore(), value = b.value.slice(0, 2000);
  const a = await unlessDeleted(() => store.createAbbreviation({ key, value }));
  return a instanceof Response ? a : json(a, 201);
}
