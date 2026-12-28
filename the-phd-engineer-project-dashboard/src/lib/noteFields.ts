import { fail, notSwitch, tooLong, tooMany, wrongTags, type Takes } from "./api";
import { flattenDoc, headingOf, normalizeDoc, NOTE_LIMITS } from "./noteDoc";
import { sanitizeHtml } from "./sanitize";
import { cut } from "./search/text";

/** What a caller sends of a note. */
export interface NoteBody { title?: string; content?: string; pinned?: boolean; doc?: unknown; header?: string; footer?: string; tags?: string[]; pageNumbers?: boolean }

/** The names of these fields, for `readJson`. */
export const NOTE_FIELDS: Takes<NoteBody> = { title: 1, content: 1, pinned: 1, doc: 1, header: 1, footer: 1, tags: 1, pageNumbers: 1 };

/** How much of a document the search reads. */
const SEARCHED = 200_000;

/** The object, when it has no other names than these. A field that is null says nothing. */
const only = (one: unknown, ...names: string[]): Record<string, unknown> | null =>
  one && typeof one === "object" && !Array.isArray(one) && Object.entries(one).every(([name, value]) => value == null || names.includes(name)) ? one as Record<string, unknown> : null;
const isText = (value: unknown): value is string => typeof value === "string";
/** `normalizeDoc` cuts a longer one. */
const isId = (value: unknown) => isText(value) && value.length <= 40;
const listOf = (value: unknown, is: (one: unknown) => boolean): value is unknown[] => Array.isArray(value) && value.every(is);
const noneOr = (value: unknown, is: (one: unknown) => boolean) => value == null || is(value);

function isPage(one: unknown): boolean {
  if (isText(one)) return true;      // the first notes had such pages
  const p = only(one, "id", "html", "heading", "index");
  return !!p && isText(p.html) && noneOr(p.id, isId) && noneOr(p.heading, isText) && noneOr(p.index, (ids) => listOf(ids, isId));
}
function isTab(one: unknown): boolean {
  const t = only(one, "id", "title", "pages");
  return !!t && listOf(t.pages, isPage) && noneOr(t.id, isId) && noneOr(t.title, isText);
}

/**
 * The answer to a note with a field of the wrong form, or null.
 * >>> RULE: a `doc` is taken only when each of its words has a place (#card1797). `normalizeDoc` reads whatever was ever stored, and
 * makes empty pages of the rest: sent with `content` in place of `html`, a note lost all its words, and no older version is kept.
 */
export function wrongNote({ doc, pinned, pageNumbers }: NoteBody): Response | null {
  const tabs = only(doc, "tabs")?.tabs;
  if (doc != null && !(listOf(tabs, isTab) && tabs.length)) return fail("doc must be { tabs: [{ title, pages: [{ html }] }] }. Nothing was saved.");
  return notSwitch("pinned", pinned) ?? notSwitch("pageNumbers", pageNumbers);
}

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
    ...(doc && format !== "md" ? { content: cut(flattenDoc(doc), SEARCHED) } : b.content != null ? { content: format === "md" ? b.content : sanitizeHtml(b.content) } : {}),
    ...(b.pinned !== undefined ? { pinned: b.pinned } : {}),
    ...(doc ? { doc } : {}),
    ...(b.header != null ? { header: b.header } : {}),
    ...(b.footer != null ? { footer: b.footer } : {}),
    ...(b.tags != null ? { tags: b.tags } : {}),
    ...(b.pageNumbers !== undefined ? { pageNumbers: b.pageNumbers } : {}),
  };
}

/**
 * The answer to a note with more in it than a note holds, or null. `note` is what `noteFields` made of it.
 * >>> WHY it names the tab and the page: a note saves itself, and somebody with 30 pages has to find the one that is too long.
 */
export function noteTooLong(note: ReturnType<typeof noteFields>): Response | null {
  const { tabs } = note.doc ?? { tabs: [] };
  return tooLong("The title", note.title, 200) ?? tooLong("The note", note.content, 200_000)
    ?? tooLong("The header", note.header, 2000) ?? tooLong("The footer", note.footer, 2000) ?? wrongTags(note.tags, NOTE_LIMITS.tags, 40)
    ?? tooMany("tabs", tabs.length, NOTE_LIMITS.tabs)
    ?? firstWrong(tabs, (t, i) => tooLong(`The name of tab ${i + 1}`, t.title, 200) ?? tooMany(`pages in the tab "${t.title}"`, t.pages.length, NOTE_LIMITS.pages)
      ?? firstWrong(t.pages, (p, n) => tooLong(`The heading of page ${n + 1} in the tab "${t.title}"`, p.heading, 200)
        ?? tooLong(`The page "${cut(headingOf(p), 60)}" in the tab "${t.title}"`, p.html, 200_000) ?? tooMany("lines in an index", p.index?.length ?? 0, 500)));
}
function firstWrong<T>(list: T[], look: (one: T, at: number) => Response | null): Response | null {
  for (const [at, one] of list.entries()) { const wrong = look(one, at); if (wrong) return wrong; }
  return null;
}
