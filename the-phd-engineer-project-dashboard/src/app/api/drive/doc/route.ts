import { getStore, getObjectStore } from "@/lib/store";
import { json, fail, guard, readJson, actorOf, savedSince, unlessDeleted } from "@/lib/api";
import { MAX_DRIVE_TEXT } from "@/lib/auth/policy";
import type { DriveNode } from "@/lib/store/types";

const textOf = async (file: DriveNode) => (await getObjectStore().get(file.objectKey!))?.toString("utf8") ?? "";
const tooLong = () => fail("A document in the Drive holds at most 500,000 characters here. Split it, or change it on your computer and upload it.", 413);

/**
 * Create or overwrite a **markdown** doc in Drive (the MD store/editor). Body:
 * { parentId?, name, content, id?, was? }. Upserts on (parent, name.md) — editing keeps the
 * node id. Content is stored raw (markdown); rendered by the viewer.
 * An edit sends the node it is about (`id`) and the text it began from (`was`): 409, and nothing
 * saved, when the file holds another text by now. A new document sends `was` "" and no `id`: 409 when the name is taken.
 * >>> RULE: an edit belongs to its file, not to a name. Somebody renamed or moved it meanwhile, and the
 * save made a second file under the old name (#card1574).
 * >>> RULE: only a caller that names neither replaces a file by its name, as `phd_add_drive_doc` says. An edit of a
 * deleted file came here with a name too, and wrote over the file somebody had made in its place.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; content?: string; id?: string; was?: string }>(req);
  let name = (b.name || "").trim().replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160) || "note";
  if (!/\.md$/i.test(name)) name += ".md";
  const content = String(b.content ?? "");
  if (content.length > MAX_DRIVE_TEXT) return tooLong();
  const store = await getStore();
  const node = b.id ? await store.getDriveNode(b.id) : null, before = node?.kind === "file" ? node : null;
  if (before?.objectKey && b.was !== undefined) {
    const there = await textOf(before);
    if (there.length > MAX_DRIVE_TEXT) return tooLong();             // the editor had only its beginning
    if (savedSince(b.was, there, content)) return fail("This file has changed. Keep your text and open the latest version.", 409);
  }
  // The edited file was deleted, perhaps with its folder: nobody would find the words in a folder that is gone.
  const lost = !!b.id && !before && !!b.parentId && !(await store.getDriveNode(b.parentId));
  const parentId = lost ? null : b.parentId ?? null;
  if (!before && (b.id || b.was !== undefined)) {
    // With the same words in it, it is this save, sent again.
    const taken = async (as: string) => { const file = await store.findDriveFile(parentId, as); return !!file && await textOf(file) !== content; };
    if (await taken(name)) {
      if (!b.id) return fail(`There is a file called ${name} here already. Choose another name.`, 409);
      const stem = name.replace(/\.md$/i, "");
      for (let n = 2; await taken(name); n++) name = `${stem} ${n}.md`;
    }
  }
  const saved = await unlessDeleted(() => store.upsertDriveFile({ id: before?.id, parentId, name, contentType: "text/markdown", size: Buffer.byteLength(content), addedBy: actorOf(req) }));
  if (saved instanceof Response) return saved;
  await getObjectStore().put(saved.objectKey!, content, "text/markdown");
  return json(saved, 201);
}
