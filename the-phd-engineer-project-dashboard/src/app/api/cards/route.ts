import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";

/** Create a card. Body: { columnId, title, body?, tags? }. */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ columnId?: string; title?: string; body?: string; tags?: string[] }>(req);
  if (!b.columnId || !b.title) return fail("columnId and title are required");
  const tags = Array.isArray(b.tags) ? b.tags.slice(0, 20).map((t) => String(t).slice(0, 60)) : [];
  const card = await (await getStore()).createCard({ columnId: b.columnId, title: b.title.slice(0, 300), body: b.body ?? null, tags });
  return json(card, 201);
}
