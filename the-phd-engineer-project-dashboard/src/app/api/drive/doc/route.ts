import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard, readJson, actorOf, savedSince } from "@/lib/api";

/**
 * Create or overwrite a **markdown** doc in Drive (the MD store/editor). Body:
 * { parentId?, name, content, id?, was? }. Upserts on (parent, name.md) — editing keeps the
 * node id. Content is stored raw (markdown); rendered by the viewer.
 * An edit sends the node it is about (`id`) and the text it began from (`was`): 409, and nothing
 * saved, when the file holds another text by now.
 * >>> RULE: an edit belongs to its file, not to a name. Somebody renamed or moved it meanwhile, and the
 * save made a second file under the old name (#card1574).
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; content?: string; id?: string; was?: string }>(req);
  let name = (b.name || "").trim().replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "note";
  if (!/\.md$/i.test(name)) name += ".md";
  const content = String(b.content ?? "").slice(0, 500_000);
  const store = await getStore();
  const node = b.id ? await store.getDriveNode(b.id) : null, before = node?.kind === "file" ? node : null;
  if (before?.objectKey && b.was !== undefined && savedSince(b.was, (await getObjectStore().get(before.objectKey))?.toString("utf8") ?? "", content)) return fail("This file has changed. Keep your text and open the latest version.", 409);
  // The edited file was deleted, perhaps with its folder: nobody would find the words in a folder that is gone.
  const lost = !!b.id && !before && !!b.parentId && !(await store.getDriveNode(b.parentId));
  const parentId = lost ? null : b.parentId ?? null;
  const saved = await store.upsertDriveFile({ id: before?.id, parentId, name, contentType: "text/markdown", size: Buffer.byteLength(content), addedBy: actorOf(req) });
  await getObjectStore().put(saved.objectKey!, content, "text/markdown");
  return json(saved, 201);
}
