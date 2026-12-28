import { getStore, getObjectStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import { driveName } from "@/lib/fileName";
import { driveKey, readDriveFile, storeFile } from "@/lib/storeFile";
import { doneBy, json, fail, guard, readJson, intoFolder, savedSince, notText, withBody, tooLong } from "@/lib/api";
import { MAX_DRIVE_TEXT } from "@/lib/auth/policy";
import type { DriveNode } from "@/lib/store/types";
import { readPrincipal } from "@/lib/auth/principal";
import { withAdders } from "@/lib/whoDidIt";

const MARKDOWN = "text/markdown";
/** The file as it is now, and its words. */
const readText = async (file: DriveNode) => {
  const now = await readDriveFile(file, (key) => getObjectStore().get(key));
  return { file: now?.file ?? file, text: now?.got.toString("utf8") ?? "" };
};
const CHANGED = "This file has changed. Keep your text and open the latest version.";
const longText = (text: string) => tooLong("The document", text, MAX_DRIVE_TEXT, "Split it, or change it on your computer and upload it.");

/**
 * Create or overwrite a **markdown** doc in Drive (the MD store/editor). Body:
 * { parentId?, name, content, id?, was? }. Upserts on (parent, name.md) — the file keeps its
 * node id, and what it held goes to the Bin. Content is stored raw (markdown); rendered by the viewer.
 * An edit sends the node it is about (`id`) and the text it began from (`was`): 409, and nothing
 * saved, when the file holds another text by now. A new document sends `was` "" and no `id`: 409 when the name is taken.
 * >>> RULE: an edit belongs to its file, not to a name. Somebody renamed or moved it meanwhile, and the
 * save made a second file under the old name (#card1574).
 * >>> RULE: only a caller that names neither replaces a file by its name, as `phd_add_drive_doc` says. An edit of a
 * deleted file came here with a name too, and wrote over the file somebody had made in its place.
 */
export const POST = (req: Request) => withBody(() => save(req));
async function save(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const b = await readJson<{ parentId?: string | null; name?: string; content?: string; id?: string; was?: string }>(req, { parentId: 1, name: 1, content: 1, id: 1, was: 1 });
  // A `was` that is no text passed for none, and the words that somebody else had saved were replaced (#card1797).
  const wrong = notText(b, "name", "content", "parentId", "id", "was"); if (wrong) return wrong;
  const asked = b.name?.trim(); if (!asked) return fail("The name is empty. Nothing was saved.");
  const full = /\.md$/i.test(asked) ? asked : `${asked}.md`, long = b.id ? null : tooLong("The name", full, 160, "Its ending .md counts too."); if (long) return long;      // an edit: Keep both puts a number on top of the 160
  let name = driveName(full);
  const content = String(b.content ?? "");
  const more = longText(content); if (more) return more;
  const store = await getStore(), key = driveKey(), next = { key, contentType: MARKDOWN, size: Buffer.byteLength(content) };
  // The page shows the answer as it is. A file that was there stays the file of whoever added it.
  const answer = async (file: DriveNode) => json((await withAdders(readPrincipal(req), [file]))[0], 201);

  for (let left = 5; b.id && left; left--) {
    const node = await store.getDriveNode(b.id);
    if (node?.kind !== "file") break;
    const { file, text } = await readText(node);
    const cut = b.was !== undefined && longText(text); if (cut) return cut;                 // the editor had only its beginning
    if (savedSince(b.was, text, content)) return fail(CHANGED, 409);
    if (text === content && file.objectKey) return answer(file);
    try {
      const saved = await storeFile(key, content, MARKDOWN, () => store.editDriveFile(file, next));
      if (!saved) break;
      // The older words are nowhere else. >>> RULE: last, and never an error: the edit is stored.
      if (file.objectKey) await getObjectStore().delete(file.objectKey).catch(() => {});
      return answer(saved);
    } catch (e) {
      // Somebody saved, renamed or moved it in this moment. What it holds now decides.
      if (!isStaleDoc(e)) throw e;
      if (left === 1) return fail(CHANGED, 409);
    }
  }

  // The edited file was deleted, perhaps with its folder: nobody would find the words in a folder that is gone.
  const lost = !!b.id && !!b.parentId && !(await store.getDriveNode(b.parentId));
  const parentId = lost ? null : b.parentId ?? null;
  for (let n = 1, first = name; ; n++) {
    if (n > 1) name = first.replace(/\.md$/i, ` ${n}.md`);
    const there = await store.findDriveFile(parentId, name);
    if (!there) break;
    // With the same words in it, it is this save, sent again. One that cannot be read is replaced, and that mends it.
    if ((await readText(there).catch(() => null))?.text === content) return answer(Object.assign(there, { replaced: false }));
    if (!b.id && b.was === undefined) break;
    if (!b.id) return fail(`There is a file called ${name} here already. Choose another name.`, 409);
  }
  const { by: addedBy, personId } = doneBy(req);
  const saved = await intoFolder(() => storeFile(key, content, MARKDOWN, () => store.upsertDriveFile({ ...next, parentId, name, addedBy, personId })));
  return saved instanceof Response ? saved : answer(saved!);
}
