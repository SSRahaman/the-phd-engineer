import { fail, tooLong, tooMany, wrongTags, type Takes } from "./api";
import { flattenDoc, headingOf, normalizeDoc } from "./noteDoc";
import { sanitizeHtml } from "./sanitize";

/** What a caller sends of a note. */
export interface NoteBody { title?: string; content?: string; pinned?: boolean; doc?: unknown; header?: string; footer?: string; tags?: string[]; pageNumbers?: boolean }

/** The names of these fields, for `readJson`. */
export const NOTE_FIELDS: Takes<NoteBody> = { title: 1, content: 1, pinned: 1, doc: 1, header: 1, footer: 1, tags: 1, pageNumbers: 1 };

/** How much of a document the search reads. */
const SEARCHED = 200_000;

/** The answer to a `doc` that is no document, or null. `normalizeDoc` made one empty page of it, and the words were gone. */
export const wrongDoc = ({ doc }: NoteBody): Response | null =>
  doc == null || Array.isArray((doc as { tabs?: unknown }).tabs) ? null : fail("doc must be { tabs: [{ title, pages: [{ html }] }] }. Nothing was saved.");

/**
 * The same, safe to store, with only the fields that were sent. A new note and an edit both go through here.
 *
 * >>> The note's OWN format decides whether `content` is HTML. For a markdown note it is markdown SOURCE, and the
 * HTML allowlist would silently eat every `<word…>` token in it (`Vec<u8>`, a fenced `<section>` sample, an
 * autolink). The md render path escapes and sanitizes its own output (lib/markdown.ts), so there is nothing to
 * defend against here. Only a doc's body is sanitized.
 *
 * The doc structure is user HTML per page. normalizeDoc() settles the SHAPE (and upcasts a legacy doc); this pass
 * settles TRUST — every page's HTML is sanitized. An index page's `index` is only a list of ids. `noteTooLong` then says
 * whether all of it has its place.
 *
 * >>> RULE: a title, a header, a footer and a heading are TEXT, and stored as they were typed. Whatever shows them escapes them
 * (React, `esc`, `para` in docx.ts). Cleaned as HTML, "Draft <confidential>" lost its last word while the page said "Saved".
 * >>> RULE: the `content` of a document is made here from its pages, for the search. It is a copy, so it alone may be cut.
 */
export function noteFields(b: NoteBody, format: "doc" | "md" | undefined) {
  const doc = (b.doc as { tabs?: unknown[] } | undefined)?.tabs && {
    tabs: normalizeDoc(b.doc).tabs.map((t) => ({
      id: t.id, title: t.title,
      pages: t.pages.map((p) => ({
        id: p.id,
        html: sanitizeHtml(p.html),
        ...(p.heading ? { heading: p.heading.replace(/\s+/g, " ").trim() } : {}),
        ...(p.index ? { index: p.index } : {}),
      })),
    })),
  };
  return {
    ...(b.title != null ? { title: b.title } : {}),
    ...(doc && format !== "md" ? { content: flattenDoc(doc).slice(0, SEARCHED) } : b.content != null ? { content: format === "md" ? b.content : sanitizeHtml(b.content) } : {}),
    ...(b.pinned !== undefined ? { pinned: !!b.pinned } : {}),
    ...(doc ? { doc } : {}),
    ...(b.header != null ? { header: b.header } : {}),
    ...(b.footer != null ? { footer: b.footer } : {}),
    ...(Array.isArray(b.tags) ? { tags: b.tags } : {}),
    ...(b.pageNumbers !== undefined ? { pageNumbers: !!b.pageNumbers } : {}),
  };
}

/**
 * The answer to a note with more in it than a note holds, or null. `note` is what `noteFields` made of it.
 * >>> WHY it names the tab and the page: a note saves itself, and somebody with 30 pages has to find the one that is too long.
 */
export function noteTooLong(note: ReturnType<typeof noteFields>): Response | null {
  const { tabs } = note.doc ?? { tabs: [] };
  return tooLong("The title", note.title, 200) ?? tooLong("The note", note.content, 200_000)
    ?? tooLong("The header", note.header, 2000) ?? tooLong("The footer", note.footer, 2000) ?? wrongTags(note.tags, 20, 40)
    ?? tooMany("tabs", tabs.length, 20)
    ?? firstWrong(tabs, (t, i) => tooLong(`The name of tab ${i + 1}`, t.title, 200) ?? tooMany(`pages in the tab "${t.title}"`, t.pages.length, 200)
      ?? firstWrong(t.pages, (p, n) => tooLong(`The heading of page ${n + 1} in the tab "${t.title}"`, p.heading, 200)
        ?? tooLong(`The page "${headingOf(p).slice(0, 60)}" in the tab "${t.title}"`, p.html, 200_000) ?? tooMany("lines in an index", p.index?.length ?? 0, 500)));
}
function firstWrong<T>(list: T[], look: (one: T, at: number) => Response | null): Response | null {
  for (const [at, one] of list.entries()) { const wrong = look(one, at); if (wrong) return wrong; }
  return null;
}
