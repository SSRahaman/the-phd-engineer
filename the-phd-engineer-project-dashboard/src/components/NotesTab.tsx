"use client";
import { useEffect, useMemo, useState } from "react";
import {
  NotebookPen, Plus, Trash2, Pencil, Check, Pin, PinOff, FileDown, FileText, FileType2,
  Search, Tag, X, ChevronLeft, ChevronRight, PanelTop, PanelBottom, Files, PenLine, BookMarked,
  ListTree, Hash, Heading, CloudUpload, CircleCheck,
} from "lucide-react";
import { DocEditor } from "./DocEditor";
import { MarkdownEditor } from "./MarkdownEditor";
import { useBenchApps, AppScopePicker } from "./AppScope";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { renderMarkdown } from "@/lib/markdown";
import { fmtTs } from "@/lib/fmt";
import {
  type NoteDoc, type NotePage, newPageId, headingOf, isIndexPage, flatPages, resolveIndex, flattenDoc,
} from "@/lib/noteDoc";

/*
  The project's NOTES.

  Two formats, CHOSEN AT CREATION and never changed afterwards (user directive):
    · doc — a document: TABS, multiple PAGES per tab, tables, colour, alignment, and header/footer
            as document properties that become real parts of the exported .docx. Pasted markdown is
            converted to formatted rich text automatically.
    · md  — plain markdown, edited in the markdown editor.
  A format switch would have to throw away structure (tabs/pages/tables), so the choice is locked
  and the editor is picked from it.

  >>> An existing note AUTO-SAVES while you work (debounced). "Create note" only exists for a note
  that doesn't exist yet — once it does, there is nothing to press.
*/

interface Note {
  id: string; projectId: string; appRef: string | null; title: string; content: string;
  format: "doc" | "md"; doc: NoteDoc | null; header: string | null; footer: string | null;
  pageNumbers: boolean; tags: string[]; pinned: boolean; createdAt: string; updatedAt: string;
}
type Draft = { id?: string; title: string; format: "doc" | "md"; content: string; doc: NoteDoc; header: string; footer: string; pageNumbers: boolean; tags: string[]; tab: number; page: number };

const blankDoc = (): NoteDoc => ({ tabs: [{ id: "t1", title: "Tab 1", pages: [{ id: newPageId(), html: "" }] }] });
/** A calm, deterministic accent per note so the list reads as a wall of distinct cards. */
const ACCENTS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#dc2626", "#7c3aed", "#db2777", "#0ea5e9"];
const accentOf = (id: string) => ACCENTS[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % ACCENTS.length];
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/** What actually gets persisted for a draft — also the auto-save change detector's input. */
const payloadOf = (d: Draft) => ({
  title: d.title, content: d.format === "doc" ? flattenDoc(d.doc) : d.content,
  ...(d.format === "doc" ? { doc: d.doc, header: d.header, footer: d.footer, pageNumbers: d.pageNumbers } : {}),
  tags: d.tags,
});

export function NotesTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState("");

  const load = () => fetch(`/api/projects/${projectId}/notes${app ? `?app=${encodeURIComponent(app)}` : ""}`)
    .then((r) => r.json()).then(setNotes).catch(() => setNotes([]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [projectId, app]);

  const allTags = useMemo(() => [...new Set((notes ?? []).flatMap((n) => n.tags))].sort(), [notes]);
  const shown = useMemo(() => (notes ?? []).filter((n) => {
    if (tagFilter && !n.tags.includes(tagFilter)) return false;
    if (!q.trim()) return true;
    const hay = `${n.title} ${plain(n.content)} ${n.tags.join(" ")}`.toLowerCase();
    return hay.includes(q.trim().toLowerCase());
  }), [notes, q, tagFilter]);

  function startNew(format: "doc" | "md") {
    setSaveState("idle"); setSavedPayload(null);
    setDraft({ title: "", format, content: "", doc: blankDoc(), header: "", footer: "", pageNumbers: false, tags: [], tab: 0, page: 0 });
  }
  function startEdit(n: Note) {
    const d: Draft = {
      id: n.id, title: n.title, format: n.format, content: n.content,
      doc: n.doc?.tabs?.length ? n.doc : blankDoc(),
      header: n.header ?? "", footer: n.footer ?? "", pageNumbers: !!n.pageNumbers, tags: [...n.tags], tab: 0, page: 0,
    };
    // Seed the change detector with what's already stored, so opening a note doesn't "save" it.
    setSavedPayload(JSON.stringify(payloadOf(d)));
    setSaveState("idle");
    setDraft(d);
  }

  // ── auto-save ─────────────────────────────────────────────────────────────────────────────────
  /*
    >>> Only an EXISTING note auto-saves: a note that has never been created has no id to PATCH, and
    silently creating one the moment somebody clicks "New doc" would litter the list. The detector
    compares the persisted payload, so cursor moves, tab switches and page navigation — which change
    the draft but not the document — never trigger a write.
  */
  const [savedPayload, setSavedPayload] = useState<string | null>(null);
  const payload = useMemo(() => (draft?.id ? JSON.stringify(payloadOf(draft)) : null), [draft]);
  const dirty = !!payload && payload !== savedPayload;

  /** Write the draft. Returns whether it landed — the caller decides what to do when it didn't. */
  async function persist(id: string, body: string) {
    setSaveState("saving");
    try {
      const res = await fetch(`/api/notes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body });
      if (res.ok) { setSavedPayload(body); setSaveState("saved"); return true; }
    } catch { /* offline / server restarting — fall through to the same honest message */ }
    // Never leave "saving…" on screen for a write that didn't land.
    setSaveState("idle");
    toast("Auto-save didn't go through — your work is still here; press Save now.", "error");
    return false;
  }

  useEffect(() => {
    if (!dirty || !draft?.id || !payload) return;
    const id = draft.id;
    const body = payload;
    const t = setTimeout(() => { void persist(id, body); }, 1200);
    return () => clearTimeout(t);
  }, [dirty, draft?.id, payload]);

  /*
    >>> EVERY exit path must clear `busy` and must never claim success it didn't get. Both buttons
    are disabled while busy, so a rejected fetch that skipped `setBusy(false)` used to trap the user
    in an editor they could neither save nor close — losing the whole document to a page reload. And
    the second request of the create flow carries the tabs/pages/header/footer: if it fails and we
    still say "saved", a multi-page document silently collapses to one concatenated page.
  */
  async function save() {
    if (!draft?.title.trim()) { toast("Give the note a title.", "warning"); return; }
    setBusy(true);
    const body = payloadOf(draft);
    try {
      if (draft.id) {
        const res = await fetch(`/api/notes/${draft.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!res.ok) { toast("Could not save the note — your work is still here, try again.", "error"); return; }
        setSavedPayload(JSON.stringify(body));
        setSaveState("saved");
        setDraft(null); load(); toast("Note saved.", "success");
        return;
      }
      // Create fixes the format; the doc structure follows in the same breath.
      const res = await fetch(`/api/projects/${projectId}/notes`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: draft.title, content: body.content, format: draft.format, tags: draft.tags, app: app || undefined }),
      });
      if (!res.ok) { toast("Could not create the note — your work is still here, try again.", "error"); return; }
      const created: Note = await res.json();
      // Keep the editor open on the now-real note, so auto-save takes over from here.
      const kept: Draft = { ...draft, id: created.id };
      if (draft.format === "doc") {
        const structure = await fetch(`/api/notes/${created.id}`, {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ doc: draft.doc, header: draft.header, footer: draft.footer, pageNumbers: draft.pageNumbers }),
        });
        if (!structure.ok) {
          // The note exists but is missing its tabs/pages — say so, and keep the real structure in hand.
          setDraft(kept); setSaveState("idle"); load();
          toast("Note created, but its tabs and pages didn't save — press Save now to retry.", "error");
          return;
        }
      }
      setSavedPayload(JSON.stringify(payloadOf(kept)));
      setDraft(kept); setSaveState("saved"); load();
      toast("Note created — it saves itself from now on.", "success");
    } catch {
      toast("Couldn't reach the server — your work is still here, try again.", "error");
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
      // Closing on an unsaved payload would discard it silently — keep the editor open instead.
      if (!ok) return;
    }
    setDraft(null); load();
  }
  async function pin(n: Note) {
    await fetch(`/api/notes/${n.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ pinned: !n.pinned }) });
    load();
  }
  async function remove(n: Note) {
    const res = await fetch(`/api/notes/${n.id}`, { method: "DELETE" });
    if (res.ok) { setNotes((p) => (p ?? []).filter((x) => x.id !== n.id)); toast("Moved to the Bin — restore it any time.", "success"); }
    else toast("Could not delete the note.", "error");
  }

  // ── draft (doc) helpers ────────────────────────────────────────────────────────────────────
  const d = draft;
  /*
    >>> Every draft update is FUNCTIONAL. Spreading the `draft` captured by this render would drop
    whatever landed between renders — typing and then immediately clicking another tab/page would
    lose the last keystrokes, because the tab switch would write back a stale doc.
  */
  const setDoc = (fn: (doc: NoteDoc) => void) =>
    setDraft((p) => { if (!p) return p; const doc = structuredClone(p.doc); fn(doc); return { ...p, doc }; });
  const setPage = (fn: (page: NotePage, doc: NoteDoc) => void) =>
    setDraft((p) => {
      if (!p) return p;
      const doc = structuredClone(p.doc);
      const page = doc.tabs[p.tab]?.pages[p.page];
      if (!page) return p;
      fn(page, doc);
      return { ...p, doc };
    });
  const goTo = (tab: number, page: number) => setDraft((p) => (p ? { ...p, tab, page } : p));
  const curTab = d?.doc.tabs[d.tab];
  const curPage: NotePage | undefined = curTab?.pages[d?.page ?? 0];

  /** Rename the given tab (explicit control + the double-click shortcut both land here). */
  function renameTab(i: number) {
    const cur = draft?.doc.tabs[i]?.title ?? "";
    const name = window.prompt("Tab name", cur);
    if (name?.trim()) setDoc((doc) => { doc.tabs[i].title = name.trim().slice(0, 200); });
  }
  /** Append a page (optionally seeded, optionally an index) to the current tab and open it. */
  function addPage(seed: Partial<NotePage>) {
    setDraft((p) => {
      if (!p) return p;
      const doc = structuredClone(p.doc);
      doc.tabs[p.tab].pages.push({ id: newPageId(), html: "", ...seed });
      return { ...p, doc, page: doc.tabs[p.tab].pages.length - 1 };
    });
  }

  if (!notes) return <p className="muted" style={{ fontSize: ".85rem" }}>Loading notes…</p>;

  return (
    <div>
      <AppScopePicker apps={apps} value={app} onChange={setApp} noun="notes" />

      {d ? (
        <div className="card" style={{ padding: ".9rem", marginBottom: "1rem", display: "grid", gap: ".7rem" }}>
          <div style={{ display: "flex", gap: ".5rem", alignItems: "center", flexWrap: "wrap" }}>
            <span className="chip" style={{ fontSize: ".66rem", display: "inline-flex", alignItems: "center", gap: ".25rem" }}>
              {d.format === "doc" ? <><FileType2 size={11} /> doc</> : <><FileText size={11} /> md</>}
              {d.id && <span className="muted"> · locked</span>}
            </span>
            <input className="input" autoFocus placeholder="Note title" value={d.title}
              onChange={(e) => setDraft((p) => (p ? { ...p, title: e.target.value } : p))} style={{ flex: "1 1 240px", fontSize: ".95rem", fontWeight: 600 }} />
            {/* auto-save state — quiet, but always answerable: "did that save?" */}
            {d.id && (
              <span className="muted" style={{ fontSize: ".7rem", display: "inline-flex", alignItems: "center", gap: ".25rem", whiteSpace: "nowrap" }}>
                {saveState === "saving" ? <><CloudUpload size={12} /> saving…</> : saveState === "saved" ? <><CircleCheck size={12} /> saved</> : <>auto-saves</>}
              </span>
            )}
          </div>

          {/* tags */}
          <div style={{ display: "flex", gap: ".35rem", alignItems: "center", flexWrap: "wrap" }}>
            <Tag size={13} className="muted" />
            {d.tags.map((t) => (
              <span key={t} className="chip" style={{ fontSize: ".68rem", display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
                {t}
                <button type="button" onClick={() => setDraft((p) => (p ? { ...p, tags: p.tags.filter((x) => x !== t) } : p))}
                  style={{ border: 0, background: "transparent", cursor: "pointer", padding: 0, lineHeight: 1 }}><X size={10} /></button>
              </span>
            ))}
            <input className="input" placeholder="add tag + Enter" value={tagInput} onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && tagInput.trim()) {
                  e.preventDefault();
                  const t = tagInput.trim().slice(0, 40);
                  setDraft((p) => (p && !p.tags.includes(t) ? { ...p, tags: [...p.tags, t] } : p));
                  setTagInput("");
                }
              }} style={{ width: 150, fontSize: ".76rem", padding: ".2rem .45rem" }} />
          </div>

          {d.format === "doc" ? (
            /*
              Document layout (user's sketch): the TAB RAIL runs down the LEFT, and the page sits in
              the middle as a sheet with its HEADER bar above it and its FOOTER bar below — the same
              furniture the exported .docx carries.
            */
            <div style={{ display: "grid", gridTemplateColumns: "minmax(120px, 168px) minmax(0, 1fr)", gap: ".9rem", alignItems: "start" }}>
              {/* ── left rail: tabs ── */}
              <div style={{ display: "grid", gap: ".3rem", position: "sticky", top: ".5rem" }}>
                <span className="muted" style={{ fontSize: ".68rem", fontWeight: 650, letterSpacing: ".04em", textTransform: "uppercase", padding: "0 .2rem" }}>Tabs</span>
                {d.doc.tabs.map((t, i) => (
                  <button key={t.id} type="button" className="btn btn-ghost"
                    onDoubleClick={() => renameTab(i)}
                    onClick={() => goTo(i, 0)}
                    title="Click to open · double-click to rename"
                    style={{
                      justifyContent: "flex-start", textAlign: "left", padding: ".35rem .5rem", fontSize: ".78rem",
                      // Tab names WRAP rather than overflow the rail.
                      whiteSpace: "normal", wordBreak: "break-word", lineHeight: 1.3, height: "auto",
                      ...(i === d.tab
                        ? { color: "var(--accent)", background: "color-mix(in srgb,var(--accent) 10%,transparent)", borderLeft: "3px solid var(--accent)" }
                        : { borderLeft: "3px solid transparent" }),
                    }}>
                    {t.title}
                  </button>
                ))}
                <div style={{ display: "flex", gap: ".2rem", flexWrap: "wrap", marginTop: ".15rem" }}>
                  <button type="button" className="btn btn-ghost" style={{ padding: ".2rem .4rem", fontSize: ".72rem" }} title="Add tab"
                    onClick={() => setDoc((doc) => { doc.tabs.push({ id: `t${doc.tabs.length + 1}${Math.random().toString(36).slice(2, 6)}`, title: `Tab ${doc.tabs.length + 1}`, pages: [{ id: newPageId(), html: "" }] }); })}>
                    <Plus size={12} /> Tab
                  </button>
                  <button type="button" className="btn btn-ghost" style={{ padding: ".2rem .4rem", fontSize: ".72rem" }} title="Rename this tab" onClick={() => renameTab(d.tab)}>
                    <PenLine size={12} />
                  </button>
                  {d.doc.tabs.length > 1 && (
                    <button type="button" className="btn btn-ghost" style={{ padding: ".2rem .4rem" }} title="Delete this tab"
                      onClick={() => { const i = d.tab; setDoc((doc) => { doc.tabs.splice(i, 1); }); setDraft((p) => (p ? { ...p, tab: Math.max(0, i - 1), page: 0 } : p)); }}>
                      <Trash2 size={12} color="var(--danger)" />
                    </button>
                  )}
                </div>
              </div>

              {/* ── centre: header bar · page sheet · footer bar ── */}
              <div style={{ display: "grid", gap: ".5rem", minWidth: 0 }}>
                {/* pages within the tab */}
                <div style={{ display: "flex", gap: ".35rem", alignItems: "center", flexWrap: "wrap" }}>
                  <Files size={13} className="muted" />
                  <span className="muted" style={{ fontSize: ".74rem" }}>Page {(d.page ?? 0) + 1} of {curTab?.pages.length ?? 1}</span>
                  <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .35rem" }} disabled={d.page <= 0} onClick={() => goTo(d.tab, d.page - 1)}><ChevronLeft size={13} /></button>
                  <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .35rem" }} disabled={d.page >= (curTab?.pages.length ?? 1) - 1} onClick={() => goTo(d.tab, d.page + 1)}><ChevronRight size={13} /></button>
                  <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .45rem", fontSize: ".74rem" }} onClick={() => addPage({})}>
                    <Plus size={12} /> Add page
                  </button>
                  {/* A REFERENCE page — seeded with a references list to fill in. */}
                  <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .45rem", fontSize: ".74rem" }} title="Add a references page"
                    onClick={() => addPage({ heading: "References", html: "<h1>References</h1><ol><li>Author, <em>Title</em> — source / URL</li><li></li></ol>" })}>
                    <BookMarked size={12} /> Reference page
                  </button>
                  {/* An INDEX page — a LIVE list of chosen headings, resolved every time it's shown. */}
                  <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .45rem", fontSize: ".74rem" }} title="Add an index page — pick the headings it lists"
                    onClick={() => addPage({ heading: "Index", index: [] })}>
                    <ListTree size={12} /> Index page
                  </button>
                  {(curTab?.pages.length ?? 1) > 1 && (
                    <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .45rem", fontSize: ".74rem", color: "var(--danger)" }}
                      onClick={() => setDraft((p) => {
                        if (!p) return p;
                        const doc = structuredClone(p.doc);
                        doc.tabs[p.tab].pages.splice(p.page, 1);
                        return { ...p, doc, page: Math.max(0, p.page - 1) };
                      })}>
                      <Trash2 size={12} /> Delete page
                    </button>
                  )}
                  <span className="muted" style={{ fontSize: ".7rem", marginLeft: "auto" }}>Each page becomes a real page break in the exported .docx.</span>
                </div>

                {/* MAIN HEADING — the page's identity, and what an index row points at. */}
                {curPage && (
                  <label className="card" style={{ display: "flex", alignItems: "center", gap: ".5rem", padding: ".4rem .7rem" }}>
                    <Heading size={12} className="muted" />
                    <span className="muted" style={{ fontSize: ".7rem", whiteSpace: "nowrap" }}>Main heading</span>
                    <input className="input" value={curPage.heading ?? ""}
                      onChange={(e) => setPage((page) => { const v = e.target.value; if (v.trim()) page.heading = v.slice(0, 200); else delete page.heading; })}
                      placeholder={headingOf(curPage)}
                      style={{ flex: 1, minWidth: 120, fontSize: ".8rem", background: "transparent" }} />
                    <span className="chip muted" style={{ fontSize: ".62rem" }} title="Heading id — index rows point at this, so the page can move anywhere without breaking them">
                      #{curPage.id}
                    </span>
                  </label>
                )}

                {/* HEADER bar — sits above the page, exactly as it will in the .docx */}
                <label className="card" style={{ display: "flex", alignItems: "center", gap: ".5rem", padding: ".4rem .7rem", background: "var(--sunken)" }}>
                  <PanelTop size={12} className="muted" />
                  <span className="muted" style={{ fontSize: ".7rem", whiteSpace: "nowrap" }}>Header</span>
                  <input className="input" value={d.header} onChange={(e) => setDraft((p) => (p ? { ...p, header: e.target.value } : p))}
                    placeholder="appears on every page — e.g. Chaizup — internal"
                    style={{ flex: 1, minWidth: 120, fontSize: ".8rem", textAlign: "center", background: "transparent" }} />
                </label>

                {/* THE PAGE — an index page is a builder, every other page is the document editor. */}
                {curPage && isIndexPage(curPage)
                  ? <IndexBuilder doc={d.doc} page={curPage} onChange={(entries) => setPage((page) => { page.index = entries; })} />
                  : <DocEditor key={`${d.tab}-${curPage?.id ?? d.page}`} value={curPage?.html ?? ""}
                      onChange={(html) => setPage((page) => { page.html = html; })} />}

                {/* FOOTER bar — with auto page numbering */}
                <label className="card" style={{ display: "flex", alignItems: "center", gap: ".5rem", padding: ".4rem .7rem", background: "var(--sunken)", flexWrap: "wrap" }}>
                  <PanelBottom size={12} className="muted" />
                  <span className="muted" style={{ fontSize: ".7rem", whiteSpace: "nowrap" }}>Footer</span>
                  <input className="input" value={d.footer} onChange={(e) => setDraft((p) => (p ? { ...p, footer: e.target.value } : p))}
                    placeholder="e.g. Confidential" style={{ flex: 1, minWidth: 120, fontSize: ".8rem", textAlign: "center", background: "transparent" }} />
                  <span style={{ display: "inline-flex", alignItems: "center", gap: ".3rem", fontSize: ".72rem", whiteSpace: "nowrap" }}
                    title="Adds a live Word PAGE/NUMPAGES field, so Word keeps the numbers correct as the document changes">
                    <input type="checkbox" checked={d.pageNumbers} onChange={(e) => setDraft((p) => (p ? { ...p, pageNumbers: e.target.checked } : p))} />
                    <Hash size={11} className="muted" /> Auto page numbers
                  </span>
                </label>
              </div>
            </div>
          ) : (
            <MarkdownEditor value={d.content} onChange={(content) => setDraft((p) => (p ? { ...p, content } : p))} minHeight={260} placeholder="Write markdown…  press / for blocks" />
          )}

          <div style={{ display: "flex", gap: ".4rem" }}>
            {d.id ? (
              <>
                <button className="btn btn-accent" disabled={busy} onClick={done}><Check size={14} /> Done</button>
                <button className="btn btn-ghost" disabled={busy} onClick={save}>Save now</button>
              </>
            ) : (
              <>
                <button className="btn btn-accent" disabled={busy} onClick={save}><Check size={14} /> Create note</button>
                <button className="btn btn-ghost" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center", flexWrap: "wrap", marginBottom: "1rem" }}>
          <button className="btn btn-accent" onClick={() => startNew("doc")} title="A document: tabs, pages, tables, colour, header/footer">
            <FileType2 size={15} /> New doc
          </button>
          <button className="btn" onClick={() => startNew("md")} title="Plain markdown">
            <FileText size={15} /> New markdown
          </button>
          <span style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", marginLeft: "auto" }}>
            <Search size={14} className="muted" />
            <input className="input" placeholder="Search notes…" value={q} onChange={(e) => setQ(e.target.value)} style={{ fontSize: ".8rem", padding: ".3rem .55rem", width: 200 }} />
          </span>
        </div>
      )}

      {/* tag filter row */}
      {!d && allTags.length > 0 && (
        <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap", marginBottom: ".9rem", alignItems: "center" }}>
          <Tag size={13} className="muted" />
          {allTags.map((t) => (
            <button key={t} type="button" className="chip" onClick={() => setTagFilter(tagFilter === t ? null : t)}
              style={{ cursor: "pointer", fontSize: ".7rem", ...(tagFilter === t ? { background: "color-mix(in srgb,var(--accent) 18%,transparent)", color: "var(--accent)" } : {}) }}>
              {t}
            </button>
          ))}
          {tagFilter && <button className="btn btn-ghost" style={{ padding: ".1rem .35rem", fontSize: ".7rem" }} onClick={() => setTagFilter(null)}><X size={11} /> clear</button>}
        </div>
      )}

      {!d && (shown.length === 0 ? (
        <div className="card" style={{ padding: "1.8rem", textAlign: "center" }}>
          <NotebookPen size={26} color="var(--muted)" />
          <p className="muted" style={{ marginTop: ".5rem", fontSize: ".85rem" }}>
            {q || tagFilter ? "No note matches that." : <>No notes yet{app ? <> for <strong>{app}</strong></> : ""} — start a doc or a markdown note.</>}
          </p>
        </div>
      ) : (
        /* The list: a card wall, each note with its own accent, format badge, preview and tags. */
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(290px,1fr))", gap: ".9rem", alignItems: "start" }}>
          {shown.map((n) => {
            const accent = accentOf(n.id);
            const preview = plain(n.format === "md" ? renderMarkdown(n.content || "") : n.content || "").slice(0, 190);
            const pages = n.doc?.tabs?.reduce((s, t) => s + t.pages.length, 0) ?? 0;
            return (
              <div key={n.id} className="card phd-drive-card" style={{ padding: 0, overflow: "hidden", borderTop: `3px solid ${accent}` }}>
                <div style={{ padding: ".8rem .9rem", display: "grid", gap: ".45rem" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: ".4rem" }}>
                    {n.pinned && <Pin size={13} color={accent} style={{ marginTop: 3, flexShrink: 0 }} />}
                    <strong style={{ fontSize: ".93rem", flex: 1, minWidth: 0, lineHeight: 1.35 }}>{n.title}</strong>
                  </div>
                  <div style={{ display: "flex", gap: ".3rem", flexWrap: "wrap", alignItems: "center" }}>
                    <span className="chip" style={{ fontSize: ".62rem", background: `color-mix(in srgb,${accent} 14%,transparent)`, color: accent, display: "inline-flex", alignItems: "center", gap: ".2rem" }}>
                      {n.format === "doc" ? <><FileType2 size={10} /> doc</> : <><FileText size={10} /> md</>}
                    </span>
                    {n.format === "doc" && n.doc && (
                      <span className="muted" style={{ fontSize: ".66rem" }}>{n.doc.tabs.length} tab{n.doc.tabs.length === 1 ? "" : "s"} · {pages} page{pages === 1 ? "" : "s"}</span>
                    )}
                    {n.tags.map((t) => <span key={t} className="chip" style={{ fontSize: ".62rem" }}>{t}</span>)}
                  </div>
                  {preview && <p className="muted" style={{ fontSize: ".78rem", lineHeight: 1.5, margin: 0 }}>{preview}{preview.length >= 190 ? "…" : ""}</p>}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: ".2rem", padding: ".4rem .6rem", borderTop: "1px solid var(--line)", background: "var(--surface)" }}>
                  <span className="muted" style={{ fontSize: ".66rem", flex: 1, minWidth: 0 }}>{fmtTs(n.updatedAt)}</span>
                  <a className="btn btn-ghost" style={{ padding: ".15rem .4rem", fontSize: ".7rem" }} href={`/api/notes/${n.id}/docx`} title="Download as Word (.docx)"><FileDown size={12} /></a>
                  <button className="btn btn-ghost" style={{ padding: ".15rem .4rem" }} title={n.pinned ? "Unpin" : "Pin"} onClick={() => pin(n)}>{n.pinned ? <PinOff size={12} /> : <Pin size={12} />}</button>
                  <button className="btn btn-ghost" style={{ padding: ".15rem .4rem" }} title="Edit" onClick={() => startEdit(n)}><Pencil size={12} /></button>
                  <ConfirmButton className="btn btn-ghost" style={{ padding: ".15rem .4rem" }}
                    question="Delete? It goes to the Bin." confirmLabel="Delete" onConfirm={() => remove(n)}>
                    <Trash2 size={12} color="var(--danger)" />
                  </ConfirmButton>
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * The INDEX page — a live table of contents.
 *
 * >>> The author picks HEADINGS, not text: each row stores only the page's heading id. Tab name,
 * printed page number and heading text are resolved on every render, so moving a page, renaming a
 * tab or editing a heading updates the index by itself, and deleting a page removes its row — there
 * is nothing to keep in sync because nothing was copied.
 */
function IndexBuilder({ doc, page, onChange }: { doc: NoteDoc; page: NotePage; onChange: (entries: string[]) => void }) {
  const entries = page.index ?? [];
  const chosen = new Set(entries);
  // Every page except index pages themselves — an index listing an index helps nobody.
  const candidates = flatPages(doc).filter((f) => !isIndexPage(f.page));
  const rows = resolveIndex(doc, entries, page.id);

  const toggle = (id: string) => onChange(chosen.has(id) ? entries.filter((x) => x !== id) : [...entries, id]);

  return (
    <div className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".45rem .7rem", borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
        <ListTree size={13} className="muted" />
        <strong style={{ fontSize: ".8rem" }}>Index page</strong>
        <span className="muted" style={{ fontSize: ".7rem" }}>
          Tick the headings to list. Tab and page references follow the document — move a page and they update themselves; delete a page and its row goes with it.
        </span>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1.15fr)", gap: 0, alignItems: "stretch" }}>
        {/* choose */}
        <div style={{ padding: ".6rem .7rem", borderRight: "1px solid var(--line)", display: "grid", gap: ".2rem", alignContent: "start", maxHeight: 340, overflowY: "auto" }}>
          <span className="muted" style={{ fontSize: ".68rem", fontWeight: 650, letterSpacing: ".04em", textTransform: "uppercase" }}>Headings</span>
          {candidates.length === 0 && <span className="muted" style={{ fontSize: ".76rem" }}>No other pages yet.</span>}
          {candidates.map((f) => (
            <label key={f.page.id} style={{ display: "flex", alignItems: "center", gap: ".45rem", fontSize: ".78rem", padding: ".18rem .25rem", borderRadius: 5, cursor: "pointer" }}>
              <input type="checkbox" checked={chosen.has(f.page.id)} onChange={() => toggle(f.page.id)} />
              <span style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{headingOf(f.page)}</span>
              <span className="muted" style={{ fontSize: ".66rem", whiteSpace: "nowrap" }}>{f.tabTitle} · p{f.printed}</span>
            </label>
          ))}
        </div>

        {/* the index as it will print */}
        <div style={{ padding: ".6rem .7rem", display: "grid", gap: ".35rem", alignContent: "start", maxHeight: 340, overflowY: "auto" }}>
          <span className="muted" style={{ fontSize: ".68rem", fontWeight: 650, letterSpacing: ".04em", textTransform: "uppercase" }}>{(page.heading ?? "").trim() || "Index"}</span>
          {rows.length === 0 ? (
            <span className="muted" style={{ fontSize: ".76rem" }}>Nothing chosen yet — tick a heading on the left.</span>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: ".78rem" }}>
              <thead>
                <tr style={{ textAlign: "left" }}>
                  <th style={{ padding: ".2rem .3rem", borderBottom: "1px solid var(--line)", fontWeight: 650 }}>Heading</th>
                  <th style={{ padding: ".2rem .3rem", borderBottom: "1px solid var(--line)", fontWeight: 650 }}>Tab</th>
                  <th style={{ padding: ".2rem .3rem", borderBottom: "1px solid var(--line)", fontWeight: 650, width: 46 }}>Page</th>
                  <th style={{ borderBottom: "1px solid var(--line)", width: 26 }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td style={{ padding: ".22rem .3rem", wordBreak: "break-word" }}>{r.heading}</td>
                    <td style={{ padding: ".22rem .3rem", wordBreak: "break-word" }} className="muted">{r.tabTitle}</td>
                    <td style={{ padding: ".22rem .3rem" }} className="muted">{r.printed}</td>
                    <td style={{ padding: ".22rem 0" }}>
                      <button type="button" className="btn btn-ghost" style={{ padding: ".1rem .25rem" }} title="Remove this row from the index"
                        onClick={() => onChange(entries.filter((x) => x !== r.id))}>
                        <X size={11} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
