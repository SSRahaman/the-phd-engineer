/**
 * The structure of a DOC-format note — and the LIVE index that hangs off it.
 *
 * A doc is tabs → pages. Every page carries a stable `id` that doubles as its HEADING ID: one page,
 * one main heading, one identifier. That identifier is the whole point —
 *
 * >>> WHY the index is not stored as HTML: an index page holds only a LIST OF PAGE IDS. Its rows —
 * tab name, printed page number, heading text — are RESOLVED every time it is shown or exported.
 * So inserting, deleting, reordering or renaming pages moves the references on their own, and a
 * page that no longer exists simply stops appearing. A frozen table of contents would go stale the
 * first time anything shifted; this one cannot.
 *
 * Page numbers here are PRINTED page numbers — counted across the whole document, tab after tab —
 * which is the same number the .docx footer's auto-numbering shows.
 */
import { elements, stripTags } from "./longText";

export interface NotePage {
  /** Stable id — also the HEADING ID an index row points at. */
  id: string;
  /** The page's rich HTML (ignored for an index page). */
  html: string;
  /** Optional override for the page's main heading; empty ⇒ taken from the first heading in `html`. */
  heading?: string;
  /** Present ⇒ this page IS an index: an ordered list of the page ids it references. */
  index?: string[];
}
export interface NoteTab { id: string; title: string; pages: NotePage[] }
export interface NoteDoc { tabs: NoteTab[] }
/**
 * How many tabs a note takes, pages a tab, and tags a note.
 * >>> RULE: the server refuses more (`noteTooLong` in noteFields.ts), so no button makes more (#card1796). test/noteEditor.test.ts
 * holds both to the same numbers.
 */
export const NOTE_LIMITS = { tabs: 20, pages: 200, tags: 20 };

export const UNTITLED_PAGE = "Untitled page";

/** What a note is called in the list. Its title can be emptied, and then the row had no words to read or to press (#card1720). */
export const noteTitle = (title: string | undefined): string => title?.trim() || "Untitled";

/** A short, collision-resistant id. Deterministic enough for our purposes, no dependency. */
export const newPageId = (): string => `p${Math.random().toString(36).slice(2, 8)}${Math.random().toString(36).slice(2, 6)}`;

const words = (html: string) => stripTags(html).replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** The first heading element's text — what a page is "called" unless the author overrides it. */
export function firstHeading(html: string): string {
  for (const { inner } of elements(html || "", /<(h[1-6])/gi)) {
    const at = inner.indexOf(">");   // the end of the opening tag
    if (at >= 0) return words(inner.slice(at + 1));
  }
  return "";
}

/** The page's main heading: the author's override, else its first heading, else a placeholder. */
export function headingOf(page: NotePage): string {
  const own = (page.heading ?? "").trim();
  if (own) return own;
  const found = firstHeading(page.html || "");
  if (found) return found;
  const body = words(page.html || "").slice(0, 60);
  return body || UNTITLED_PAGE;
}

export const isIndexPage = (page: NotePage): boolean => Array.isArray(page.index);

/**
 * Accept anything that has ever been stored as a doc and return the current shape.
 *
 * >>> Legacy docs stored pages as bare HTML strings. Upcasting HERE (rather than at each call site)
 * means every reader — editor, export, search — sees one shape and none of them has to care.
 */
export function normalizeDoc(raw: unknown): NoteDoc {
  const tabsIn = Array.isArray((raw as NoteDoc | null)?.tabs) ? (raw as NoteDoc).tabs : [];
  const seen = new Set<string>();
  const uniq = (want: string) => {
    let id = want || newPageId();
    while (seen.has(id)) id = newPageId();
    seen.add(id);
    return id;
  };
  const tabs: NoteTab[] = tabsIn.map((t, ti) => {
    const pagesIn: unknown[] = Array.isArray(t?.pages) ? (t.pages as unknown[]) : [];
    return {
      id: String(t?.id ?? `t${ti + 1}`).slice(0, 40),
      title: String(t?.title ?? `Tab ${ti + 1}`),
      pages: pagesIn.map((p): NotePage => {
        if (typeof p === "string") return { id: uniq(""), html: p };
        const o = (p ?? {}) as Partial<NotePage>;
        const page: NotePage = { id: uniq(String(o.id ?? "").slice(0, 40)), html: String(o.html ?? "") };
        if (typeof o.heading === "string" && o.heading.trim()) page.heading = o.heading;
        if (Array.isArray(o.index)) page.index = o.index.map((x) => String(x).slice(0, 40));
        return page;
      }),
    };
  });
  return { tabs: tabs.length ? tabs : [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: "" }] }] };
}

export interface FlatPage {
  tabIndex: number; tabId: string; tabTitle: string;
  pageIndex: number; page: NotePage;
  /** 1-based printed page number across the WHOLE document — what the footer numbering shows. */
  printed: number;
}

/** Every page of the doc in printed order, each tagged with where it lives and its printed number. */
export function flatPages(doc: NoteDoc): FlatPage[] {
  const out: FlatPage[] = [];
  let printed = 0;
  doc.tabs.forEach((t, tabIndex) =>
    t.pages.forEach((page, pageIndex) => {
      out.push({ tabIndex, tabId: t.id, tabTitle: t.title, pageIndex, page, printed: ++printed });
    }),
  );
  return out;
}

export interface IndexRow { id: string; tabTitle: string; printed: number; heading: string }

/**
 * Turn an index page's stored ids into its CURRENT rows.
 *
 * >>> Ids that no longer resolve are dropped, which is exactly the "delete the page → the index row
 * goes with it" behaviour — no cleanup pass, no dangling reference, nothing to keep in sync.
 * An index never lists itself.
 */
export function resolveIndex(doc: NoteDoc, entries: string[] | undefined, selfId?: string): IndexRow[] {
  if (!entries?.length) return [];
  const by = new Map(flatPages(doc).map((f) => [f.page.id, f]));
  const rows: IndexRow[] = [];
  const done = new Set<string>();
  for (const id of entries) {
    if (id === selfId || done.has(id)) continue;
    const f = by.get(id);
    if (!f) continue; // the page it pointed at is gone
    done.add(id);
    rows.push({ id, tabTitle: f.tabTitle, printed: f.printed, heading: headingOf(f.page) });
  }
  return rows;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The index page rendered as a real table — built fresh from the doc, never stored. */
export function indexHtml(doc: NoteDoc, page: NotePage): string {
  const rows = resolveIndex(doc, page.index, page.id);
  const title = (page.heading ?? "").trim() || "Index";
  const body = rows.length
    ? rows.map((r) => `<tr><td><p>${esc(r.heading)}</p></td><td><p>${esc(r.tabTitle)}</p></td><td><p>${r.printed}</p></td></tr>`).join("")
    : `<tr><td><p>No headings chosen yet.</p></td><td><p></p></td><td><p></p></td></tr>`;
  return `<h1>${esc(title)}</h1><table><tbody><tr><th><p>Heading</p></th><th><p>Tab</p></th><th><p>Page</p></th></tr>${body}</tbody></table>`;
}

/** A page's HTML as it should be READ (index pages resolve; ordinary pages are themselves). */
export const pageHtml = (doc: NoteDoc, page: NotePage): string => (isIndexPage(page) ? indexHtml(doc, page) : page.html);

/** The doc flattened to one searchable/plain body — what `note.content` stores. */
export const flattenDoc = (doc: NoteDoc): string => flatPages(doc).map((f) => pageHtml(doc, f.page)).join("\n");
