import { getStore } from "@/lib/store";
import { json, fail, guard, notText, readJson, unlessDeleted, withBody, tooLong } from "@/lib/api";

/** List abbreviations (the rich editor's `$`-menu expansions). Read is open. */
export async function GET() {
  return json(await (await getStore()).listAbbreviations());
}

/** Create/update an abbreviation. Body: { key, value }. Key is unique (upsert). */
export const POST = (req: Request) => withBody(() => save(req));
async function save(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ key?: string; value?: string }>(req, { key: 1, value: 1 });
  const wrong = notText(b, "key", "value"); if (wrong) return wrong;
  const key = (b.key || "").trim().replace(/^\$/, "");
  if (!key) return fail("key is required (letters, numbers, underscore) — used as $key");
  if (/[^A-Za-z0-9_]/.test(key)) return fail("The key can hold letters, numbers and underscores only. Nothing was saved.");
  if (!b.value?.trim()) return fail("value is required");
  const long = tooLong("The key", key, 40) ?? tooLong("The text", b.value, 2000); if (long) return long;
  const store = await getStore(), { value } = b;
  const a = await unlessDeleted(() => store.createAbbreviation({ key, value }));
  return a instanceof Response ? a : json(a, 201);
}
