import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard, readJson, actorOf, savedSince } from "@/lib/api";

/**
 * Create or overwrite a **markdown** doc in Drive (the MD store/editor). Body:
 * { parentId?, name, content, id?, was? }. Upserts on (parent, name.md) — editing keeps the
 * node id. Content is stored raw (markdown); rendered by the viewer.
 * An edit sends the node it is about (`id`) and the text it began from (`was`): 409, and nothing
 * saved, when the file holds another text by now.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; content?: string; id?: string; was?: string }>(req);
  let name = (b.name || "").trim().replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "note";
  if (!/\.md$/i.test(name)) name += ".md";
  const content = String(b.content ?? "").slice(0, 500_000);
  const store = await getStore();
  const before = b.id && b.was !== undefined ? await store.getDriveNode(b.id) : null;
  if (before?.objectKey && savedSince(b.was, (await getObjectStore().get(before.objectKey))?.toString("utf8") ?? "", content)) return fail("This file has changed. Keep your text and open the latest version.", 409);
  const node = await store.upsertDriveFile({ parentId: b.parentId ?? null, name, contentType: "text/markdown", size: Buffer.byteLength(content), addedBy: actorOf(req) });
  await getObjectStore().put(node.objectKey!, content, "text/markdown");
  return json(node, 201);
}
