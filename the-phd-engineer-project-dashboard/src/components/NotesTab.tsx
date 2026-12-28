"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, FileDown, Pin, Plus, Trash2, X } from "lucide-react";
import { clearDrafts } from "@/lib/drafts";
import { plural } from "@/lib/fmt";
import { stripTags } from "@/lib/longText";
import {
  type NoteDoc, type NotePage, NOTE_LIMITS, newPageId, headingOf, isIndexPage, flatPages, noteTitle, resolveIndex, flattenDoc,
} from "@/lib/noteDoc";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { DocEditor } from "./DocEditor";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "./MarkdownViewer";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { failure, send } from "./board/api";
import { Badge } from "./ui/Badge";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { keepFocus, takeFocus } from "./ui/keepFocus";
import { MenuButton } from "./ui/Menu";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { TagField } from "./ui/TagField";
import { OtherText, Unsaved } from "./Unsaved";
import { useDraft, useDraftOwner, useEdit, type Edit } from "./useDraft";
import { getJson, useFetched } from "./ui/useFetched";

/*
  Notes.

  Two formats, CHOSEN AT CREATION and never changed afterwards:
    doc: a document with tabs, several pages per tab, tables, colour, and a header and footer
         that become real parts of the exported .docx.
    md:  plain markdown.
  Switching format would have to throw structure away, so the choice is locked.

  >>> An existing note SAVES ITSELF while you work (debounced). "Create note" only exists for a
  note that does not exist yet; once it does, there is nothing to press.

  >>> RULE: what is typed in a note stays in this browser until the server has it (docs/drafts.md, #card1372).
  Another tab, a reload, a lost line and a refused save lose nothing, and a note somebody else has changed
  meanwhile is never written over without a question.
  >>> RULE: the editor changes none of it without a word (#card1796). What is too long goes to the server whole, which says where it is
  and by how much, and that stands in the editor until the note is saved. No button makes more than fits (`NOTE_LIMITS`).
*/

type Format = "doc" | "md";
interface Note {
  id: string; projectId: string; appRef: string | null; title: string; content: string;
  format: Format; doc: NoteDoc | null; header: string | null; footer: string | null;
  pageNumbers: boolean; tags: string[]; pinned: boolean; createdAt: string; updatedAt: string;
}
/** What a person writes in a note. */
interface Words { title: string; content: string; doc: NoteDoc; header: string; footer: string; pageNumbers: boolean; tags: string[] }
/** The page of a document that is on the screen. */
interface Place { tab: number; page: number }

const plain = (html: string) => stripTags(html).replace(/\s+/g, " ").trim();
/** Always the same one: a new document is compared with it. */
const BLANK_DOC: NoteDoc = { tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: "p1", html: "" }] }] };
/** The words the server has for a note. For a new note, none. */
const wordsOf = (n: Note | null, format: Format): Words => ({
  title: n?.title ?? "", content: format === "md" ? n?.content ?? "" : "", doc: format === "doc" && n?.doc?.tabs?.length ? n.doc : BLANK_DOC,
  header: n?.header ?? "", footer: n?.footer ?? "", pageNumbers: !!n?.pageNumbers, tags: n?.tags ?? [],
});
const same = (a: Words, b: Words) => JSON.stringify(a) === JSON.stringify(b);
/** What is sent of them. */
const bodyOf = ({ title, content, tags, ...doc }: Words, format: Format) =>
  format === "doc" ? { title, tags, content: flattenDoc(doc.doc), ...doc } : { title, tags, content };
/** The name the words of a note that does not exist yet are kept under: one of each format. */
const newNote = (projectId: string, app: string, format: Format) => `project/${projectId}/note/${format}${app && `?${app}`}`;
const FORMATS: Record<Format, string> = { doc: "Document", md: "Markdown" };

export function NotesTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const url = `/api/projects/${projectId}/notes${app ? `?app=${encodeURIComponent(app)}` : ""}`;
  const { data: notes, failed, reload, setData } = useFetched<Note[]>(url);
  /** The note in the editor. `note` is null for one that does not exist yet. */
  const [open, setOpen] = useState<{ format: Format; note: Note | null } | null>(null);
  /** The note whose editor was closed last, or the format of a new one. Its button takes the focus back, or the next Tab begins at the top of the page. */
  const [left, setLeft] = useState("");
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const owner = useDraftOwner();

  const allTags = useMemo(() => [...new Set((notes ?? []).flatMap((n) => n.tags))].sort(), [notes]);
  const needle = q.trim().toLowerCase();
  const shown = (notes ?? []).filter((n) => {
    if (tagFilter && !n.tags.includes(tagFilter)) return false;
    return !needle || `${n.title} ${plain(n.content)} ${n.tags.join(" ")}`.toLowerCase().includes(needle);
  });
  // Notes that were begun and never created.
  const newDoc = useDraft<Edit<Words>>(newNote(projectId, app, "doc")).now, newMd = useDraft<Edit<Words>>(newNote(projectId, app, "md")).now;
  const begun = needle || tagFilter ? [] : [{ format: "doc" as const, words: newDoc }, { format: "md" as const, words: newMd }].filter((b) => b.words);

  /** A save was answered with the whole note. The list has it at once, and is read again when the editor is left. */
  function saved(note: Note, id: string | null) {
    setOpen((o) => (o && (o.note?.id ?? null) === id ? { ...o, note } : o));
    setData((all) => (all?.some((n) => n.id === note.id) ? all.map((n) => (n.id === note.id ? note : n)) : [note, ...(all ?? [])]));
  }
  /** Somebody changed the note in the editor. Reads what is there now, for the person to compare. */
  async function newest(id: string): Promise<Note | null> {
    const note = (await getJson<Note[]>(url, "no-store")).data?.find((n) => n.id === id);
    if (note) saved(note, id);
    return note ?? null;
  }
  async function pin(n: Note) {
    const reply = await send("PATCH", `/api/notes/${n.id}`, { pinned: !n.pinned });
    if (!reply.ok) toast(failure("The pin was not changed.", reply), "error");
    reload();
  }
  async function remove(n: Note) {
    const reply = await send("DELETE", `/api/notes/${n.id}`);
    if (!reply.ok) { toast(failure("The note was not deleted.", reply), "error"); return; }
    clearDrafts(owner, `note/${n.id}`);
    reload();
  }

  if (notes === undefined) return <Spinner label="Loading notes" />;
  if (open) {
    return <NoteEditor key={open.format} projectId={projectId} app={app} format={open.format} note={open.note} onSaved={saved} newest={newest}
      onClose={() => { setLeft(open.note?.id ?? open.format); setOpen(null); }} onLeft={reload} />;
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={setApp} noun="notes" />
        <button type="button" className="btn btn-sm btn-primary" autoFocus={left === "doc" && !newDoc} onClick={() => setOpen({ format: "doc", note: null })}><Plus size={14} aria-hidden /> New document</button>
        <button type="button" className="btn btn-sm" autoFocus={left === "md" && !newMd} onClick={() => setOpen({ format: "md", note: null })}><Plus size={14} aria-hidden /> New markdown note</button>
        <input className="input input-sm w-search push-end" type="search" aria-label="Search notes" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {allTags.length > 0 && (
        <div className="cluster" role="group" aria-label="Filter by tag">
          {allTags.map((t) => <button key={t} type="button" className="tag" aria-pressed={tagFilter === t} onClick={() => setTagFilter(tagFilter === t ? null : t)}>{t}</button>)}
        </div>
      )}

      {failed && <LoadFailed what="The notes" {...failed} />}
      {!notes && begun.length === 0 ? null : shown.length + begun.length === 0 ? (
        <div className="panel"><EmptyState title={needle || tagFilter ? "No note matches." : "No notes yet."} /></div>
      ) : (
        <ul className="list card">
          {begun.map(({ format, words }) => (
            <li key={format} className="row">
              <span className="row-main">
                <button type="button" className="row-title row-link" autoFocus={left === format} onClick={() => setOpen({ format, note: null })}>{noteTitle(words?.value.title)}</button>
                <span className="row-meta"><span>{FORMATS[format]}</span><span>Not saved yet</span></span>
              </span>
            </li>
          ))}
          {shown.map((n) => {
            const title = noteTitle(n.title);
            return (
              <li key={n.id} className="row">
                <span className="row-main">
                  <button type="button" className="row-title row-link" autoFocus={left === n.id} onClick={() => setOpen({ format: n.format, note: n })}>{title}</button>
                  <NoteMeta note={n} />
                </span>
                <span className="row-end is-inline">
                  <a className="icon-btn" href={`/api/notes/${n.id}/docx`} aria-label={`Download ${title} as a Word file`}><FileDown size={14} /></a>
                  <button type="button" className="icon-btn" aria-pressed={n.pinned} aria-label={n.pinned ? `Unpin ${title}` : `Pin ${title}`} onClick={() => void pin(n)}><Pin size={14} /></button>
                  <ConfirmButton className="icon-btn" aria-label={`Delete ${title}`} question="Delete this note? It moves to the bin." confirmLabel="Delete" onConfirm={() => void remove(n)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function NoteMeta({ note: n }: { note: Note }) {
  const unsaved = !!useDraft(`note/${n.id}`).now;
  const pages = n.doc?.tabs?.reduce((sum, t) => sum + t.pages.length, 0) ?? 0;
  return (
    <span className="row-meta">
      <span>{FORMATS[n.format]}</span>
      {n.format === "doc" && n.doc && <span>{plural(n.doc.tabs.length, "tab")}, {plural(pages, "page")}</span>}
      {n.pinned && <span>Pinned</span>}
      {n.tags.map((t) => <span key={t} className="tag">{t}</span>)}
      <RelativeTime iso={n.updatedAt} />
      {unsaved && <span>Some words are not saved yet</span>}
    </span>
  );
}

function NoteEditor({ projectId, app, format, note, onSaved, newest, onClose, onLeft }: {
  projectId: string; app: string; format: Format;
  /** What the server has. Null while the note does not exist. */
  note: Note | null;
  /** The server answered with the newest note, for the one with this id (null: it was just created). */
  onSaved: (note: Note, id: string | null) => void;
  newest: (id: string) => Promise<Note | null>;
  onClose: () => void;
  /** The editor is gone and its last words are saved, or refused. */
  onLeft: () => void;
}) {
  const there = useMemo(() => wordsOf(note, format), [note, format]);
  const edit = useEdit(note ? `note/${note.id}` : newNote(projectId, app, format), there);
  // >>> WHY the words stay on the screen as they were sent: the server cleans a document (a table, a link), and its
  // copy in the editor would take the caret away from somebody who goes on typing.
  const [sentAs, setSentAs] = useState<{ words: Words; version: string } | null>(null);
  const d = edit.now?.value ?? (sentAs && sentAs.version === note?.updatedAt ? sentAs.words : there);
  const [at, setAt] = useState<Place>({ tab: 0, page: 0 });
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Why the words are not saved. A message at the corner of the screen is gone after some seconds. */
  const [why, setWhy] = useState("");

  /*
    >>> Every change starts from the NEWEST words, not from those of this render: typing and then at once clicking
    another tab would drop the last keystrokes. A save that waited its turn and an upload that ends late find what is
    current here too.
  */
  const now = useRef({ words: d, at, note });
  useEffect(() => { now.current = { words: d, at, note }; });
  const [typed, setTyped] = useState(0);
  function update(fn: (w: Words) => Words) {
    now.current.words = fn(now.current.words);
    edit.type(now.current.words);
    setTyped((n) => n + 1);
  }
  const setDoc = (fn: (doc: NoteDoc, p: Place) => Partial<Place> | void) => {
    const doc = structuredClone(now.current.words.doc), to = fn(doc, now.current.at);
    update((w) => ({ ...w, doc }));
    if (to) setAt((p) => ({ ...p, ...to }));
  };
  const setPage = (fn: (page: NotePage) => void) => setDoc((doc, p) => { const page = doc.tabs[p.tab]?.pages[p.page]; if (page) fn(page); });
  const goTo = (tab: number, page: number) => setAt({ tab, page });
  /** With the last tab or page that fits, its button goes away. The control beside it has the keyboard then. */
  const holdFocus = () => { const at = document.activeElement; if (at instanceof HTMLElement) keepFocus(at); };
  const addTab = () => {
    holdFocus();
    setDoc((doc) => { doc.tabs.push({ id: `t${doc.tabs.length + 1}${Math.random().toString(36).slice(2, 6)}`, title: `Tab ${doc.tabs.length + 1}`, pages: [{ id: newPageId(), html: "" }] }); return { tab: doc.tabs.length - 1, page: 0 }; });
  };
  const addPage = (seed: Partial<NotePage>) => {
    holdFocus();
    setDoc((doc, p) => { doc.tabs[p.tab].pages.push({ id: newPageId(), html: "", ...seed }); return { page: doc.tabs[p.tab].pages.length - 1 }; });
  };
  const addTag = (tag: string) => { update((w) => (w.tags.includes(tag) ? w : { ...w, tags: [...w.tags, tag] })); return true; };
  /** The field for a tag. With 20 of them it is not there, and comes back as one goes: `takeFocus` gives it the keyboard then. */
  const tagField = useRef<HTMLInputElement | null>(null);
  const tagFieldIs = useCallback((el: HTMLInputElement | null) => { tagField.current = el; takeFocus(el); }, []);
  /**
   * >>> RULE: the keyboard goes to the field and never to the x of the next tag. An Enter that is held down would take all of them away (#card1795).
   * >>> WHY only after a key (`detail` is 0): on a phone the field would open the keyboard over half of the note, with each tag that is taken out.
   */
  const removeTag = (tag: string, e: MouseEvent<HTMLElement>) => { if (e.detail === 0) keepFocus(tagField.current ?? e.currentTarget); update((w) => ({ ...w, tags: w.tags.filter((t) => t !== tag) })); };

  /** Brings what is typed so far to the server. Returns whether nothing is left. */
  async function write(asked: boolean): Promise<boolean> {
    const sent = edit.read(), from = now.current.note;
    if (!sent) return true;
    // >>> RULE: words that began from another text than the server has wait for the person's choice (`OtherText`).
    if (!from || !same(sent.was, wordsOf(from, format))) return false;
    setSaving(true);
    const reply = await send<Note>("PATCH", `/api/notes/${from.id}`, { ...bodyOf(sent.value, format), base: from.updatedAt });
    setSaving(false);
    if (reply.data) {
      setWhy("");
      now.current.note = reply.data;
      setSentAs({ words: sent.value, version: reply.data.updatedAt });
      onSaved(reply.data, from.id);
      return edit.saved(sent, wordsOf(reply.data, format));
    }
    if (reply.status === 409) {
      const other = await newest(from.id);
      if (other) now.current.note = other;
      // Only its pin was changed. That is no other text.
      if (other && same(sent.was, wordsOf(other, format))) return write(asked);
    }
    const reason = reply.status === 404 ? "The note was deleted, so it was not saved. Your text is still here. Copy it, or look for the note in the Bin."
      : failure("The note was not saved.", reply);
    setWhy(reply.status === 409 ? "" : reason);      // for that one there is a question of its own (`OtherText`)
    // After the first refusal the editor says it. A message after every pause would be noise.
    if (asked || !edit.waiting) toast(reason, "error");
    edit.wait();
    return false;
  }
  const newestWrite = useRef(write);
  useEffect(() => { newestWrite.current = write; });
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  /** One save after the other, so each names the version that the one before has made. */
  const save = useCallback((asked = false): Promise<boolean> => {
    const mine = turn.current.then(() => newestWrite.current(asked));
    turn.current = mine;
    return mine;
  }, []);
  // An existing note saves itself a moment after the last key, and at once when it is left. Words that were only
  // found here wait: the person decides whether they are saved.
  const touched = useRef(false);
  useEffect(() => {
    if (!typed) return;
    touched.current = true;
    const t = setTimeout(() => { void save(); }, 1200);
    return () => clearTimeout(t);
  }, [typed, save]);
  // >>> WHY `onLeft` waits for that save: a list that was read in the same moment put the note's earlier text back, and
  // the next edit of it was refused.
  useEffect(() => () => { void (touched.current ? save() : Promise.resolve()).then(onLeft); }, [save, onLeft]);

  async function create() {
    const sent = edit.read();
    if (!sent?.value.title.trim()) { toast("Give the note a title.", "warning"); return; }
    setBusy(true);
    const reply = await send<Note>("POST", `/api/projects/${projectId}/notes`, { ...bodyOf(sent.value, format), id: sent.id, format, app: app || undefined });
    // An earlier save of this new note did arrive, only its answer did not. The note is there, with other words.
    const made = !reply.data && reply.status === 409 ? await newest(sent.id) : null;
    setBusy(false);
    if (!reply.data) {
      if (made) { edit.saved(null, there, `note/${made.id}`); onSaved(made, null); } else edit.wait();
      const reason = failure("The note was not saved.", reply);
      setWhy(made ? "" : reason);
      toast(reason, "error");
      return;
    }
    setWhy("");
    // The editor stays open on the note that exists now, so saving itself takes over from here.
    setSentAs({ words: sent.value, version: reply.data.updatedAt });
    onSaved(reply.data, null);
    if (!edit.saved(sent, wordsOf(reply.data, format), `note/${reply.data.id}`)) setTyped((n) => n + 1);
  }
  /** Saves and goes back. A refused save stays here, where the reason is seen. */
  async function done() {
    setBusy(true);
    const ok = await save(true);
    setBusy(false);
    if (ok) onClose();
  }
  function discard() { edit.discard(); setSentAs(null); setWhy(""); if (!note) onClose(); }

  const tab = d.doc.tabs[at.tab];
  const page: NotePage | undefined = tab?.pages[at.page];
  const pageCount = tab?.pages.length ?? 1;
  return (
    <section className="panel stack" aria-label={note ? "Note editor" : "New note"}>
      <div className="toolbar">
        {/* A way back that decides nothing: what is not saved stays, and the list says so. Not while the note is being
            created: the answer opens it, and it took the place of the note that was begun meanwhile. */}
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onClose}><ArrowLeft size={14} aria-hidden /> All notes</button>
        <Badge tone="neutral">{FORMATS[format]}</Badge>
        {edit.changed ? null : edit.waiting || !edit.kept ? <Unsaved waiting={edit.waiting} kept={edit.kept} />
          : note && <span className="meta" aria-live="polite">{saving ? "Saving" : sentAs && !edit.now ? "Saved" : "Saves as you type"}</span>}
      </div>
      {why && edit.now && !edit.changed && <p className="error-text" role="status">{why}</p>}
      <input className="input" autoFocus aria-label="Note title" placeholder="Title" value={d.title} onChange={(e) => update((w) => ({ ...w, title: e.target.value }))} />
      {edit.changed && (
        <OtherText what="the note" onKeep={() => { edit.keep(); setTyped((n) => n + 1); }} onUse={discard}>
          <p><strong>{there.title}</strong></p>
          <MarkdownViewer value={note?.content ?? ""} rich={format === "doc"} title={there.title} />
        </OtherText>
      )}

      <div className="cluster">
        <span className="label">Tags</span>
        {d.tags.map((t) => (
          <span key={t} className="tag">{t}<button type="button" aria-label={`Remove tag ${t}`} onClick={(e) => removeTag(t, e)}><X size={10} /></button></span>
        ))}
        {/* >>> WHY the sentence takes the keyboard: it went on to the last tag, and one more Enter took that tag away. */}
        {d.tags.length < NOTE_LIMITS.tags ? <TagField ref={tagFieldIs} label="Add a tag" onAdd={addTag} /> : <span ref={takeFocus} tabIndex={-1} className="meta">A note takes up to {NOTE_LIMITS.tags} tags.</span>}
      </div>

      {format === "doc" ? (
        <div className="doc-layout">
          <nav className="doc-rail" aria-label="Tabs of this document">
            {d.doc.tabs.map((t, i) => (
              <button key={t.id} type="button" className="nav-item" aria-current={i === at.tab ? "true" : undefined} onClick={() => goTo(i, 0)}>{t.title}</button>
            ))}
            <span className="cluster">
              {d.doc.tabs.length < NOTE_LIMITS.tabs ? <button type="button" className="btn btn-sm btn-ghost" onClick={addTab}><Plus size={12} aria-hidden /> Tab</button>
                : <span className="meta">A note takes up to {NOTE_LIMITS.tabs} tabs.</span>}
              <PromptButton key={tab?.id} className="btn btn-sm btn-ghost" label="Tab name" defaultValue={tab?.title ?? ""} submitLabel="Rename"
                onSubmit={(name) => setDoc((doc, p) => { if (doc.tabs[p.tab]) doc.tabs[p.tab].title = name; })}>Rename</PromptButton>
              {d.doc.tabs.length > 1 && (
                <ConfirmButton className="btn btn-sm btn-ghost" question={`Delete the tab ${tab?.title ?? ""} and its pages?`} confirmLabel="Delete"
                  onConfirm={() => setDoc((doc, p) => { doc.tabs.splice(p.tab, 1); return { tab: Math.max(0, p.tab - 1), page: 0 }; })}>Delete tab</ConfirmButton>
              )}
            </span>
          </nav>

          <div className="stack-sm">
            <div className="toolbar">
              <span className="meta">Page {at.page + 1} of {pageCount}</span>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Previous page" disabled={at.page <= 0} onClick={() => goTo(at.tab, at.page - 1)}><ChevronLeft size={14} /></button>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Next page" disabled={at.page >= pageCount - 1} onClick={() => goTo(at.tab, at.page + 1)}><ChevronRight size={14} /></button>
              {pageCount < NOTE_LIMITS.pages ? (
                <MenuButton className="btn btn-sm" label="Add page" showLabel align="start"
                  items={[
                    { id: "blank", label: "Blank page", onSelect: () => addPage({}) },
                    { id: "refs", label: "References page", onSelect: () => addPage({ heading: "References", html: "<h1>References</h1><ol><li>Author, <em>Title</em>, source or URL</li><li></li></ol>" }) },
                    { id: "index", label: "Index page", onSelect: () => addPage({ heading: "Index", index: [] }) },
                  ]}><Plus size={12} aria-hidden /></MenuButton>
              ) : <span className="meta">A tab takes up to {NOTE_LIMITS.pages} pages.</span>}
              {pageCount > 1 && (
                <ConfirmButton className="btn btn-sm btn-ghost" question="Delete this page?" confirmLabel="Delete"
                  onConfirm={() => setDoc((doc, p) => { doc.tabs[p.tab].pages.splice(p.page, 1); return { page: Math.max(0, p.page - 1) }; })}>Delete page</ConfirmButton>
              )}
            </div>

            {page && (
              <label className="doc-strip">
                <span className="label">Main heading</span>
                <input className="input input-sm" value={page.heading ?? ""} placeholder={headingOf(page)}
                  onChange={(e) => { const v = e.target.value; setPage((pg) => { if (v.trim()) pg.heading = v; else delete pg.heading; }); }} />
                <span className="ref">#{page.id}</span>
              </label>
            )}
            <label className="doc-strip">
              <span className="label">Header</span>
              <input className="input input-sm" value={d.header} placeholder="Printed at the top of every page" onChange={(e) => update((w) => ({ ...w, header: e.target.value }))} />
            </label>

            {/* An index page is a builder; every other page is the document editor. */}
            {page && isIndexPage(page)
              ? <IndexBuilder doc={d.doc} page={page} onChange={(entries) => setPage((pg) => { pg.index = entries; })} />
              : <DocEditor key={`${at.tab}-${page?.id ?? at.page}`} value={page?.html ?? ""} onChange={(html) => setPage((pg) => { pg.html = html; })} projectId={projectId} />}

            <div className="doc-strip">
              <label className="label" htmlFor="note-footer">Footer</label>
              <input id="note-footer" className="input input-sm" value={d.footer} placeholder="Printed at the bottom of every page" onChange={(e) => update((w) => ({ ...w, footer: e.target.value }))} />
              <label className="check-line"><input type="checkbox" checked={d.pageNumbers} onChange={(e) => update((w) => ({ ...w, pageNumbers: e.target.checked }))} /> Page numbers</label>
            </div>
          </div>
        </div>
      ) : (
        <MarkdownEditor value={d.content} onChange={(content) => update((w) => ({ ...w, content }))} rows={14} placeholder="Markdown. Press / for blocks." projectId={projectId} />
      )}

      <div className="cluster">
        {note ? (
          <>
            <button type="button" className="btn btn-primary" disabled={busy || edit.changed} onClick={() => void done()}>Done</button>
            <button type="button" className="btn" disabled={busy || edit.changed} onClick={() => void save(true)}>Save now</button>
            {edit.waiting && !edit.changed && <button type="button" className="btn" disabled={busy} onClick={(e) => { keepFocus(e.currentTarget); discard(); }}>Discard</button>}
          </>
        ) : (
          <>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>Create note</button>
            <button type="button" className="btn" disabled={busy} onClick={discard}>{edit.waiting ? "Discard" : "Cancel"}</button>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The index page: a table of contents that stays current.
 *
 * >>> The author picks HEADINGS, not text: each row stores only the page's heading id. Tab name,
 * printed page number and heading text are resolved on every render, so moving a page, renaming a
 * tab or editing a heading updates the index, and deleting a page removes its row. Nothing was
 * copied, so there is nothing to keep in step.
 */
function IndexBuilder({ doc, page, onChange }: { doc: NoteDoc; page: NotePage; onChange: (entries: string[]) => void }) {
  const entries = page.index ?? [];
  const chosen = new Set(entries);
  // An index that lists an index helps nobody.
  const candidates = flatPages(doc).filter((f) => !isIndexPage(f.page));
  const rows = resolveIndex(doc, entries, page.id);
  const toggle = (id: string) => onChange(chosen.has(id) ? entries.filter((x) => x !== id) : [...entries, id]);

  return (
    <div className="card split">
      <fieldset className="stack-sm scroll-box">
        <legend className="label">Headings to list</legend>
        {candidates.length === 0 && <p className="muted">No other pages yet.</p>}
        {candidates.map((f) => (
          <label key={f.page.id} className="check-line">
            <input type="checkbox" checked={chosen.has(f.page.id)} onChange={() => toggle(f.page.id)} />
            <span>{headingOf(f.page)} <span className="meta">{f.tabTitle}, page {f.printed}</span></span>
          </label>
        ))}
      </fieldset>
      <div className="stack-sm scroll-box">
        <span className="label">{(page.heading ?? "").trim() || "Index"}</span>
        {rows.length === 0 ? <p className="muted">No heading chosen.</p> : (
          <table className="table">
            <thead><tr><th>Heading</th><th>Tab</th><th>Page</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label="Heading">{r.heading}</td>
                  <td data-label="Tab">{r.tabTitle}</td>
                  <td data-label="Page">{r.printed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
