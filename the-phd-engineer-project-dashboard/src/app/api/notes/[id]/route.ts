import { getStore } from "@/lib/store";
import { NOTE_FIELDS, noteFields, noteTooLong, wrongNote, type NoteBody } from "@/lib/noteFields";
import { doneBy, json, fail, guard, readJson, notText, withBody } from "@/lib/api";
import { isStaleDoc } from "@/lib/store/rows";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Edit a note. Body: { title?, content?, pinned?, doc?, header?, footer?, tags?, pageNumbers?, base? }.
 * `base` is the note's `updatedAt` the edit started from: 409, and nothing saved, when the note has changed since.
 * An empty title is taken here: the editor saves by itself, also while somebody is writing another title.
 */
export const PATCH = (req: Request, ctx: Ctx) => withBody(() => edit(req, ctx));
async function edit(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<NoteBody & { base?: string }>(req, { ...NOTE_FIELDS, base: 1 });
  const wrong = notText(b, "title", "content", "header", "footer", "base") ?? wrongNote(b); if (wrong) return wrong;
  const existing = b.content != null || b.doc != null ? await (await getStore()).findNote(id) : null;
  // Stored where no page shows them, the words were back in the answer and gone with the next save (#card1797). The editor sends both.
  if (existing?.format === "doc" && b.doc == null) return fail("This note has pages: send them in doc. Nothing was saved.");
  if (existing?.format === "md" && b.doc != null) return fail("This note is Markdown and has no pages: send its text in content. Nothing was saved.");
  const patch = noteFields(b, existing?.format), long = noteTooLong(patch); if (long) return long;
  try {
    const note = await (await getStore()).updateNote(id, patch, b.base);
    return note ? json(note) : fail("note not found", 404);
  } catch (e) {
    if (isStaleDoc(e)) return fail("The note has changed. Keep your text and open the latest version.", 409);
    throw e;
  }
}

/** Delete a note — it goes to the BIN, restorable. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await (await getStore()).deleteNote(id, doneBy(req)))) return fail("There is no such note. Nothing was deleted.", 404);
  return json({ ok: true, binned: true });
}
