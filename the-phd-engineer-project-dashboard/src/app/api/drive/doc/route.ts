import { getStore, getObjectStore } from "@/lib/store";
import { json, guard, readJson, actorOf, unlessDeleted } from "@/lib/api";

/**
 * Create or overwrite a **markdown** doc in Drive (the MD store/editor). Body:
 * { parentId?, name, content }. Upserts on (parent, name.md) — editing keeps the
 * node id. Content is stored raw (markdown); rendered by the viewer.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; content?: string }>(req);
  let name = (b.name || "").trim().replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "note";
  if (!/\.md$/i.test(name)) name += ".md";
  const content = String(b.content ?? "").slice(0, 500_000);
  const store = await getStore();
  const node = await unlessDeleted(() => store.upsertDriveFile({ parentId: b.parentId ?? null, name, contentType: "text/markdown", size: Buffer.byteLength(content), addedBy: actorOf(req) }));
  if (node instanceof Response) return node;
  await getObjectStore().put(node.objectKey!, content, "text/markdown");
  return json(node, 201);
}
