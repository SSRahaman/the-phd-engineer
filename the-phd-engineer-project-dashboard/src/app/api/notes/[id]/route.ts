import { getStore } from "@/lib/store";
import { sanitizeHtml } from "@/lib/sanitize";
import { normalizeDoc } from "@/lib/noteDoc";
import { json, fail, guard, readJson } from "@/lib/api";
import { isStaleDoc } from "@/lib/store/rows";

type Ctx = { params: Promise<{ id: string }> };

/** A heading is TEXT — never markup, whatever the caller sent. */
const stripTags = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/**
 * Edit a note. Body: { title?, content?, pinned?, doc?, header?, footer?, tags?, pageNumbers?, base? }.
 * `base` is the note's `updatedAt` the edit started from: 409, and nothing saved, when the note has changed since.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ title?: string; content?: string; pinned?: boolean; doc?: unknown; header?: string; footer?: string; tags?: string[]; pageNumbers?: boolean; base?: string }>(req);
  /*
    The doc structure is user HTML per page. normalizeDoc() settles the SHAPE (and upcasts a legacy
    doc); this pass settles TRUST — every page's HTML is sanitized and every field capped. An index
    page's `index` is only a list of ids, so it needs bounding, not sanitizing.
  */
  const doc = (b.doc as { tabs?: unknown[] } | undefined)?.tabs
    ? (() => {
        const n = normalizeDoc(b.doc);
        return { tabs: n.tabs.slice(0, 20).map((t) => ({
          id: t.id, title: t.title.slice(0, 200),
          pages: t.pages.slice(0, 200).map((p) => ({
            id: p.id,
            html: sanitizeHtml(p.html).slice(0, 200_000),
            ...(p.heading ? { heading: stripTags(sanitizeHtml(p.heading)).slice(0, 200) } : {}),
            ...(p.index ? { index: p.index.slice(0, 500) } : {}),
          })),
        })) };
      })()
    : undefined;
  /*
    >>> The note's OWN format decides whether `content` is HTML. For a markdown note it is markdown
    source, and the HTML allowlist would delete every `<word…>` token in it (`Vec<u8>`, a fenced
    `<section>` sample, an autolink) on every save — invisibly. Only a doc's body is sanitized.
  */
  const existing = b.content !== undefined ? await (await getStore()).findNote(id) : null;
  const content = b.content === undefined ? undefined
    : (existing?.format === "md" ? b.content : sanitizeHtml(b.content));
  const patch = {
    ...(b.title !== undefined ? { title: b.title.slice(0, 200) } : {}),
    ...(content !== undefined ? { content: content.slice(0, 200_000) } : {}),
    ...(b.pinned !== undefined ? { pinned: !!b.pinned } : {}),
    ...(doc !== undefined ? { doc } : {}),
    ...(b.header !== undefined ? { header: sanitizeHtml(b.header).slice(0, 2000) } : {}),
    ...(b.footer !== undefined ? { footer: sanitizeHtml(b.footer).slice(0, 2000) } : {}),
    ...(b.tags !== undefined ? { tags: b.tags.slice(0, 20).map((t) => String(t).slice(0, 40)) } : {}),
    ...(b.pageNumbers !== undefined ? { pageNumbers: !!b.pageNumbers } : {}),
  };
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
  await (await getStore()).deleteNote(id);
  return json({ ok: true, binned: true });
}
