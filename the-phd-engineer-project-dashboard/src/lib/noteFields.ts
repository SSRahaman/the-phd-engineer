import { stripTags } from "./longText";
import { normalizeDoc } from "./noteDoc";
import { sanitizeHtml } from "./sanitize";

/** What a caller sends of a note. */
export interface NoteBody { title?: string; content?: string; pinned?: boolean; doc?: unknown; header?: string; footer?: string; tags?: string[]; pageNumbers?: boolean }

/** A heading is TEXT — never markup, whatever the caller sent. */
const words = (s: string) => stripTags(s).replace(/\s+/g, " ").trim();

/**
 * The same, safe to store, with only the fields that were sent. A new note and an edit both go through here.
 *
 * >>> The note's OWN format decides whether `content` is HTML. For a markdown note it is markdown SOURCE, and the
 * HTML allowlist would silently eat every `<word…>` token in it (`Vec<u8>`, a fenced `<section>` sample, an
 * autolink). The md render path escapes and sanitizes its own output (lib/markdown.ts), so there is nothing to
 * defend against here. Only a doc's body is sanitized.
 *
 * The doc structure is user HTML per page. normalizeDoc() settles the SHAPE (and upcasts a legacy doc); this pass
 * settles TRUST — every page's HTML is sanitized and every field capped. An index page's `index` is only a list of
 * ids, so it needs bounding, not sanitizing.
 */
export function noteFields(b: NoteBody, format: "doc" | "md" | undefined) {
  const doc = (b.doc as { tabs?: unknown[] } | undefined)?.tabs && {
    tabs: normalizeDoc(b.doc).tabs.slice(0, 20).map((t) => ({
      id: t.id, title: t.title.slice(0, 200),
      pages: t.pages.slice(0, 200).map((p) => ({
        id: p.id,
        html: sanitizeHtml(p.html).slice(0, 200_000),
        ...(p.heading ? { heading: words(sanitizeHtml(p.heading)).slice(0, 200) } : {}),
        ...(p.index ? { index: p.index.slice(0, 500) } : {}),
      })),
    })),
  };
  return {
    ...(b.title !== undefined ? { title: b.title.slice(0, 200) } : {}),
    ...(b.content !== undefined ? { content: (format === "md" ? b.content : sanitizeHtml(b.content)).slice(0, 200_000) } : {}),
    ...(b.pinned !== undefined ? { pinned: !!b.pinned } : {}),
    ...(doc ? { doc } : {}),
    ...(b.header !== undefined ? { header: sanitizeHtml(b.header).slice(0, 2000) } : {}),
    ...(b.footer !== undefined ? { footer: sanitizeHtml(b.footer).slice(0, 2000) } : {}),
    ...(Array.isArray(b.tags) ? { tags: b.tags.slice(0, 20).map((t) => String(t).slice(0, 40)) } : {}),
    ...(b.pageNumbers !== undefined ? { pageNumbers: !!b.pageNumbers } : {}),
  };
}
