import { entriesOf, scopeOf, wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { newPageId } from "@/lib/noteDoc";
import { NOTE_FIELDS, noteFields, noteTooLong, wrongNote, type NoteBody } from "@/lib/noteFields";
import { isStaleDoc, isTaken } from "@/lib/store/rows";
import { json, fail, guard, projectGone, notText, readJson, withBody, wrongId } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/** A project's notes. `?app=` scopes them to one app of a Frappe bench (like docs/memory). */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const store = await getStore();
  // In the order of `listNotes`: pinned ones first, then the one changed last.
  return json(await entriesOf(await scopeOf(store, id, new URL(req.url).searchParams.get("app")), (app) => store.listNotes(id, app),
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)));
}

/**
 * Write a note. Body: { title, content?, format?, tags?, app?, doc?, header?, footer?, pageNumbers?, pinned?, id? }. `id`: see `wrongId`.
 * A document comes with its tabs and pages (`doc`). Without them it gets one page, which holds `content`.
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const gone = await projectGone(id); if (gone) return gone;
  const b = await readJson<NoteBody & { app?: string; format?: string; id?: string }>(req, { ...NOTE_FIELDS, app: 1, format: 1, id: 1 });
  const wrong = notText(b, "title", "content", "header", "footer", "app") ?? wrongId(b.id) ?? wrongNote(b); if (wrong) return wrong;
  if (!b.title?.trim()) return fail("title is required");
  if (b.format != null && b.format !== "doc" && b.format !== "md") return fail('format must be "doc" or "md". Nothing was saved.');
  if (b.doc != null && b.format !== "doc") return fail('A note with pages needs format "doc". Nothing was saved.');
  // >>> `format` is fixed HERE, at creation, and can never be patched later (a doc and a markdown
  // note are different documents — silently converting one into the other would lose structure).
  const format = b.format === "doc" ? "doc" : "md";
  const sent = noteFields(b, format), long = noteTooLong(sent) ?? await wrongApp(id, b.app); if (long) return long;
  const { title = "", content = "", doc, header, footer, pageNumbers, pinned, tags = [] } = sent;
  const store = await getStore(), chosen = b.id ?? undefined, words = {
    title, content, tags, header, footer, pageNumbers, pinned,
    doc: format === "doc" ? doc ?? { tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: content }] }] } : null,
  };
  try {
    return json(await store.createNote({ id: chosen, projectId: id, appRef: b.app ?? null, format, ...words }), 201);
  } catch (e) {
    if (!chosen || !isTaken(e)) throw e;
    // An edit that names no version of the note: it answers the note when the words are the same, and is refused otherwise.
    const made = (await store.findNote(chosen))?.projectId === id ? await store.updateNote(chosen, words, "").catch((stale) => { if (isStaleDoc(stale)) return null; throw stale; }) : null;
    return made ? json(made) : fail("This note was saved before, with other words. Keep your text and open the note.", 409);
  }
}
