"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileDown, Pin, Plus, Trash2, X } from "lucide-react";
import { plural } from "@/lib/fmt";
import {
  type NoteDoc, type NotePage, newPageId, headingOf, isIndexPage, flatPages, resolveIndex, flattenDoc,
} from "@/lib/noteDoc";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { DocEditor } from "./DocEditor";
import { MarkdownEditor } from "./MarkdownEditor";
import { PromptButton } from "./PromptButton";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { MenuButton } from "./ui/Menu";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";

/*
  Notes.

  Two formats, CHOSEN AT CREATION and never changed afterwards:
    doc: a document with tabs, several pages per tab, tables, colour, and a header and footer
         that become real parts of the exported .docx.
    md:  plain markdown.
  Switching format would have to throw structure away, so the choice is locked.

  >>> An existing note SAVES ITSELF while you work (debounced). "Create note" only exists for a
  note that does not exist yet; once it does, there is nothing to press.
*/

interface Note {
  id: string; projectId: string; appRef: string | null; title: string; content: string;
  format: "doc" | "md"; doc: NoteDoc | null; header: string | null; footer: string | null;
  pageNumbers: boolean; tags: string[]; pinned: boolean; createdAt: string; updatedAt: string;
}
type Draft = { id?: string; title: string; format: "doc" | "md"; content: string; doc: NoteDoc; header: string; footer: string; pageNumbers: boolean; tags: string[]; tab: number; page: number };

const JSON_HEADERS = { "content-type": "application/json" };
const blankDoc = (): NoteDoc => ({ tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: "" }] }] });
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/** What is stored for a draft. Also what the auto-save compares, so moving between pages saves nothing. */
const payloadOf = (d: Draft) => ({
  title: d.title, content: d.format === "doc" ? flattenDoc(d.doc) : d.content,
  ...(d.format === "doc" ? { doc: d.doc, header: d.header, footer: d.footer, pageNumbers: d.pageNumbers } : {}),
  tags: d.tags,
});

export function NotesTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const { data: notes, failed, reload } = useFetched<Note[]>(`/api/projects/${projectId}/notes${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [savedPayload, setSavedPayload] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  const allTags = useMemo(() => [...new Set((notes ?? []).flatMap((n) => n.tags))].sort(), [notes]);
  const needle = q.trim().toLowerCase();
  const shown = (notes ?? []).filter((n) => {
    if (tagFilter && !n.tags.includes(tagFilter)) return false;
    return !needle || `${n.title} ${plain(n.content)} ${n.tags.join(" ")}`.toLowerCase().includes(needle);
  });

  function startNew(format: "doc" | "md") {
    setSaveState("idle"); setSavedPayload(null);
    setDraft({ title: "", format, content: "", doc: blankDoc(), header: "", footer: "", pageNumbers: false, tags: [], tab: 0, page: 0 });
  }
  function startEdit(n: Note) {
    const d: Draft = {
      id: n.id, title: n.title, format: n.format, content: n.content, doc: n.doc?.tabs?.length ? n.doc : blankDoc(),
      header: n.header ?? "", footer: n.footer ?? "", pageNumbers: !!n.pageNumbers, tags: [...n.tags], tab: 0, page: 0,
    };
    // Seed the comparison with what is already stored, so opening a note does not save it.
    setSavedPayload(JSON.stringify(payloadOf(d)));
    setSaveState("idle");
    setDraft(d);
  }

  /*
    >>> Only an EXISTING note saves itself: a note that was never created has no id to write to,
    and creating one the moment "New document" is clicked would litter the list.
  */
  const payload = useMemo(() => (draft?.id ? JSON.stringify(payloadOf(draft)) : null), [draft]);
  const dirty = !!payload && payload !== savedPayload;

  /** Write the draft. Returns whether it landed; the caller decides what to do when it did not. */
  async function persist(id: string, body: string): Promise<boolean> {
    setSaveState("saving");
    const res = await fetch(`/api/notes/${id}`, { method: "PATCH", headers: JSON_HEADERS, body }).catch(() => null);
    if (res?.ok) { setSavedPayload(body); setSaveState("saved"); return true; }
    // Never leave "Saving" on screen for a write that did not land.
    setSaveState("idle");
    toast("The note was not saved. Your text is still here; press Save now.", "error");
    return false;
  }
  // The newest `persist` for the timer below, without making the timer restart on every render.
  const persistRef = useRef(persist);
  useEffect(() => { persistRef.current = persist; });
  const draftId = draft?.id;
  useEffect(() => {
    if (!dirty || !draftId || !payload) return;
    const t = setTimeout(() => { void persistRef.current(draftId, payload); }, 1200);
    return () => clearTimeout(t);
  }, [dirty, draftId, payload]);

  /*
    >>> EVERY exit path clears `busy` and none claims a success it did not get. Creating a document
    takes two requests and the second carries the tabs, pages, header and footer: if it fails and
    this said "saved", a multi-page document would silently collapse to one page.
  */
  async function save() {
    if (!draft) return;
    if (!draft.title.trim()) { toast("Give the note a title.", "warning"); return; }
    setBusy(true);
    try {
      const body = payloadOf(draft);
      if (draft.id) {
        if (await persist(draft.id, JSON.stringify(body))) { setDraft(null); reload(); }
        return;
      }
      const res = await fetch(`/api/projects/${projectId}/notes`, {
        method: "POST", headers: JSON_HEADERS,
        body: JSON.stringify({ title: draft.title, content: body.content, format: draft.format, tags: draft.tags, app: app || undefined }),
      }).catch(() => null);
      if (!res?.ok) { toast("The note was not created. Your text is still here; try again.", "error"); return; }
      const created = (await res.json()) as Note;
      // Keep the editor open on the now-real note, so saving itself takes over from here.
      const kept: Draft = { ...draft, id: created.id };
      if (draft.format === "doc") {
        const structure = await fetch(`/api/notes/${created.id}`, {
          method: "PATCH", headers: JSON_HEADERS,
          body: JSON.stringify({ doc: draft.doc, header: draft.header, footer: draft.footer, pageNumbers: draft.pageNumbers }),
        }).catch(() => null);
        if (!structure?.ok) {
          setDraft(kept); setSaveState("idle"); reload();
          toast("The note was created, but its tabs and pages were not saved. Press Save now to retry.", "error");
          return;
        }
      }
      setSavedPayload(JSON.stringify(payloadOf(kept)));
      setDraft(kept); setSaveState("saved"); reload();
    } finally {
      setBusy(false);
    }
  }
  /** Close the editor, writing anything the debounce still owed. */
  async function done() {
    if (dirty && draft?.id && payload) {
      setBusy(true);
      const ok = await persist(draft.id, payload);
      setBusy(false);
      // Closing on text that was not saved would discard it silently: stay open instead.
      if (!ok) return;
    }
    setDraft(null);
    reload();
  }
  async function pin(n: Note) {
    const res = await fetch(`/api/notes/${n.id}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ pinned: !n.pinned }) }).catch(() => null);
    if (!res?.ok) toast("The pin was not changed. Try again.", "error");
    reload();
  }
  async function remove(n: Note) {
    const res = await fetch(`/api/notes/${n.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) { toast("The note was not deleted. Try again.", "error"); return; }
    reload();
  }

  /*
    >>> Every draft update is FUNCTIONAL. Spreading the draft captured by this render would drop
    whatever landed between renders: typing and then at once clicking another tab would lose the
    last keystrokes, because the tab switch would write back a stale document.
  */
  const update = (fn: (p: Draft) => Draft) => setDraft((p) => (p ? fn(p) : p));
  const setDoc = (fn: (doc: NoteDoc, p: Draft) => Partial<Draft> | void) =>
    update((p) => { const doc = structuredClone(p.doc); const more = fn(doc, p); return { ...p, doc, ...(more ?? {}) }; });
  const setPage = (fn: (page: NotePage) => void) =>
    setDoc((doc, p) => { const page = doc.tabs[p.tab]?.pages[p.page]; if (page) fn(page); });
  const goTo = (tab: number, page: number) => update((p) => ({ ...p, tab, page }));
  const addPage = (seed: Partial<NotePage>) =>
    setDoc((doc, p) => { doc.tabs[p.tab].pages.push({ id: newPageId(), html: "", ...seed }); return { page: doc.tabs[p.tab].pages.length - 1 }; });

  if (notes === undefined) return <Spinner label="Loading notes" />;

  if (draft) {
    const d = draft;
    const tab = d.doc.tabs[d.tab];
    const page: NotePage | undefined = tab?.pages[d.page];
    const pageCount = tab?.pages.length ?? 1;
    return (
      <section className="panel stack" aria-label={d.id ? "Note editor" : "New note"}>
        <div className="toolbar">
          <input className="input grow" autoFocus aria-label="Note title" placeholder="Title" value={d.title} onChange={(e) => update((p) => ({ ...p, title: e.target.value }))} />
          <Badge tone="neutral">{d.format === "doc" ? "Document" : "Markdown"}</Badge>
          {d.id && <span className="meta" aria-live="polite">{saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved" : "Saves as you type"}</span>}
        </div>

        <div className="cluster">
          <span className="label">Tags</span>
          {d.tags.map((t) => (
            <span key={t} className="tag">{t}<button type="button" aria-label={`Remove tag ${t}`} onClick={() => update((p) => ({ ...p, tags: p.tags.filter((x) => x !== t) }))}><X size={10} /></button></span>
          ))}
          <input className="tag-input" aria-label="Add a tag" placeholder="Add tag"
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const t = e.currentTarget.value.trim().slice(0, 40);
              e.currentTarget.value = "";
              if (t) update((p) => (p.tags.includes(t) ? p : { ...p, tags: [...p.tags, t] }));
            }} />
        </div>

        {d.format === "doc" ? (
          <div className="doc-layout">
            <nav className="doc-rail" aria-label="Tabs of this document">
              {d.doc.tabs.map((t, i) => (
                <button key={t.id} type="button" className="nav-item" aria-current={i === d.tab ? "true" : undefined} onClick={() => goTo(i, 0)}>{t.title}</button>
              ))}
              <span className="cluster">
                <button type="button" className="btn btn-sm btn-ghost"
                  onClick={() => setDoc((doc) => { doc.tabs.push({ id: `t${doc.tabs.length + 1}${Math.random().toString(36).slice(2, 6)}`, title: `Tab ${doc.tabs.length + 1}`, pages: [{ id: newPageId(), html: "" }] }); return { tab: doc.tabs.length - 1, page: 0 }; })}>
                  <Plus size={12} aria-hidden /> Tab
                </button>
                <PromptButton key={tab?.id} className="btn btn-sm btn-ghost" label="Tab name" defaultValue={tab?.title ?? ""} submitLabel="Rename"
                  onSubmit={(name) => setDoc((doc, p) => { if (doc.tabs[p.tab]) doc.tabs[p.tab].title = name.slice(0, 200); })}>Rename</PromptButton>
                {d.doc.tabs.length > 1 && (
                  <ConfirmButton className="btn btn-sm btn-ghost" question={`Delete the tab ${tab?.title ?? ""} and its pages?`} confirmLabel="Delete"
                    onConfirm={() => setDoc((doc, p) => { doc.tabs.splice(p.tab, 1); return { tab: Math.max(0, p.tab - 1), page: 0 }; })}>Delete tab</ConfirmButton>
                )}
              </span>
            </nav>

            <div className="stack-sm">
              <div className="toolbar">
                <span className="meta">Page {d.page + 1} of {pageCount}</span>
                <button type="button" className="icon-btn icon-btn-sm" aria-label="Previous page" disabled={d.page <= 0} onClick={() => goTo(d.tab, d.page - 1)}><ChevronLeft size={14} /></button>
                <button type="button" className="icon-btn icon-btn-sm" aria-label="Next page" disabled={d.page >= pageCount - 1} onClick={() => goTo(d.tab, d.page + 1)}><ChevronRight size={14} /></button>
                <MenuButton className="btn btn-sm" label="Add page" showLabel align="start"
                  items={[
                    { id: "blank", label: "Blank page", onSelect: () => addPage({}) },
                    { id: "refs", label: "References page", onSelect: () => addPage({ heading: "References", html: "<h1>References</h1><ol><li>Author, <em>Title</em>, source or URL</li><li></li></ol>" }) },
                    { id: "index", label: "Index page", onSelect: () => addPage({ heading: "Index", index: [] }) },
                  ]}><Plus size={12} aria-hidden /></MenuButton>
                {pageCount > 1 && (
                  <ConfirmButton className="btn btn-sm btn-ghost" question="Delete this page?" confirmLabel="Delete"
                    onConfirm={() => setDoc((doc, p) => { doc.tabs[p.tab].pages.splice(p.page, 1); return { page: Math.max(0, p.page - 1) }; })}>Delete page</ConfirmButton>
                )}
              </div>

              {page && (
                <label className="doc-strip">
                  <span className="label">Main heading</span>
                  <input className="input input-sm" value={page.heading ?? ""} placeholder={headingOf(page)}
                    onChange={(e) => { const v = e.target.value; setPage((pg) => { if (v.trim()) pg.heading = v.slice(0, 200); else delete pg.heading; }); }} />
                  <span className="ref">#{page.id}</span>
                </label>
              )}
              <label className="doc-strip">
                <span className="label">Header</span>
                <input className="input input-sm" value={d.header} placeholder="Printed at the top of every page" onChange={(e) => update((p) => ({ ...p, header: e.target.value }))} />
              </label>

              {/* An index page is a builder; every other page is the document editor. */}
              {page && isIndexPage(page)
                ? <IndexBuilder doc={d.doc} page={page} onChange={(entries) => setPage((pg) => { pg.index = entries; })} />
                : <DocEditor key={`${d.tab}-${page?.id ?? d.page}`} value={page?.html ?? ""} onChange={(html) => setPage((pg) => { pg.html = html; })} projectId={projectId} />}

              <div className="doc-strip">
                <label className="label" htmlFor="note-footer">Footer</label>
                <input id="note-footer" className="input input-sm" value={d.footer} placeholder="Printed at the bottom of every page" onChange={(e) => update((p) => ({ ...p, footer: e.target.value }))} />
                <label className="check-line"><input type="checkbox" checked={d.pageNumbers} onChange={(e) => update((p) => ({ ...p, pageNumbers: e.target.checked }))} /> Page numbers</label>
              </div>
            </div>
          </div>
        ) : (
          <MarkdownEditor value={d.content} onChange={(content) => update((p) => ({ ...p, content }))} rows={14} placeholder="Markdown. Press / for blocks." projectId={projectId} />
        )}

        <div className="cluster">
          {d.id ? (
            <>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void done()}>Done</button>
              <button type="button" className="btn" disabled={busy} onClick={() => void save()}>Save now</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Create note</button>
              <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
            </>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={setApp} noun="notes" />
        <button type="button" className="btn btn-sm btn-primary" onClick={() => startNew("doc")}><Plus size={14} aria-hidden /> New document</button>
        <button type="button" className="btn btn-sm" onClick={() => startNew("md")}><Plus size={14} aria-hidden /> New markdown note</button>
        <input className="input input-sm w-search push-end" type="search" aria-label="Search notes" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {allTags.length > 0 && (
        <div className="cluster" role="group" aria-label="Filter by tag">
          {allTags.map((t) => <button key={t} type="button" className="tag" aria-pressed={tagFilter === t} onClick={() => setTagFilter(tagFilter === t ? null : t)}>{t}</button>)}
        </div>
      )}

      {failed && <LoadFailed what="The notes" {...failed} />}
      {!notes ? null : shown.length === 0 ? (
        <div className="panel"><EmptyState title={needle || tagFilter ? "No note matches." : "No notes yet."} /></div>
      ) : (
        <ul className="list card">
          {shown.map((n) => {
            const pages = n.doc?.tabs?.reduce((sum, t) => sum + t.pages.length, 0) ?? 0;
            return (
              <li key={n.id} className="row">
                <span className="row-main">
                  <button type="button" className="row-title row-link" onClick={() => startEdit(n)}>{n.title}</button>
                  <span className="row-meta">
                    <span>{n.format === "doc" ? "Document" : "Markdown"}</span>
                    {n.format === "doc" && n.doc && <span>{plural(n.doc.tabs.length, "tab")}, {plural(pages, "page")}</span>}
                    {n.pinned && <span>Pinned</span>}
                    {n.tags.map((t) => <span key={t} className="tag">{t}</span>)}
                    <RelativeTime iso={n.updatedAt} />
                  </span>
                </span>
                <span className="row-end is-inline">
                  <a className="icon-btn" href={`/api/notes/${n.id}/docx`} aria-label={`Download ${n.title} as a Word file`}><FileDown size={14} /></a>
                  <button type="button" className="icon-btn" aria-pressed={n.pinned} aria-label={n.pinned ? `Unpin ${n.title}` : `Pin ${n.title}`} onClick={() => void pin(n)}><Pin size={14} /></button>
                  <ConfirmButton className="icon-btn" aria-label={`Delete ${n.title}`} question="Delete this note? It moves to the bin." confirmLabel="Delete" onConfirm={() => void remove(n)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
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
