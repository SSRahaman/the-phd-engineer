"use client";
import { ShareAccess } from "./ShareAccess";
import { rewriteScreenshots } from "@/lib/docs/images";
import { clearDrafts } from "@/lib/drafts";
import { docsStamp, folderTrail, pagePath, screenshotPath } from "@/lib/docs/pageTree";
import { folderPaths, PathTree, Screenshots } from "./PathTree";
import { ProjectSyncPanel } from "./project/ProjectSyncPanel";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { DOC_AUDIENCES, DocPageList } from "./DocPageList";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownViewer } from "./MarkdownViewer";
import { PageText, useOpenPage, usePageText, type PageCopy } from "./PageText";
import { toast } from "./Toaster";
import { OtherText, Unsaved } from "./Unsaved";
import { failure, send } from "./board/api";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { getJson, useFetched } from "./ui/useFetched";
import { keepFocus } from "./ui/keepFocus";
import { useFocusBack } from "./ui/useFocusBack";
import { useLive } from "@/lib/useLive";
import { useDraft, useDraftOwner, useEdit, type Edit } from "./useDraft";

/*
  Docs — what has been written about the project: pages for the people who build it and pages for
  the people who use it.

  >>> WHY the repository's own .md files are listed by name and not opened: the files are on the
  user's machine and the server never reads it. The index reports which ones exist and which
  folders have none; reading one is a job for the editor or for Claude in the terminal.

  >>> RULE: what is typed in a page stays in this browser until the server has it (docs/drafts.md, #card1372).
  Its editor opens by itself when the page is opened again, and other pages can be read meanwhile.
*/

interface Doc { id: string; syncPath?:string; imageHash?:string; kind: string; title: string; updatedAt: string }
interface DocsIndex { files: string[]; undocumentedDirs: string[] }
/** What a person writes in a page. */
interface Words { kind: string; title: string; content: string }
const wordsOf = (kind: string, page?: { title: string; content: string }): Words => ({ kind, title: page?.title ?? "", content: page?.content ?? "" });
const sameWords = (a: Words, b: Words) => a.title === b.title && a.content === b.content;
/**
 * The name the words of a page that does not exist yet are kept under.
 * >>> RULE: it holds the app, and the words hold the audience it was started for. Back changes the web address while
 * the editor is open, and the page would be filed where the reader of that address looks for another one.
 */
const newPage = (projectId: string, app: string) => `project/${projectId}/page${app && `?${app}`}`;
/** The editor the person opened or typed in. `id` is "" for a page that does not exist yet. */
interface Editing { key: string; app: string; id: string }

// >>> WHY "first 500": the agent stops at 500 files and 200 folders (MAX_DOC_FILES and MAX_UNDOCUMENTED
// in its lib/index/walk.mjs). A full list says so, or a folder missing from it would look absent.
const atMost = (list: string[], limit: number): string => (list.length === limit ? `first ${limit}` : String(list.length));

/** The web address of Docs in one scope. */
const docsAddress = (projectId: string, app: string): string => `/projects/${projectId}?tab=knowledge&sub=docs${app && `&app=${encodeURIComponent(app)}`}`;

export function DocsTab({ projectId, docsIndex, defaultApp }: { projectId: string; docsIndex: DocsIndex; defaultApp?: string | null }) {
  const reported = useBenchApps(projectId);
  // The project's own app stays on offer when no computer has reported the bench: its pages would be out of reach.
  const apps = defaultApp && !reported.includes(defaultApp) ? [defaultApp, ...reported] : reported;
  // >>> WHY Docs opens on the whole bench and not on the project's app, as the other tabs do: `phd docs
  // sync` files every page at bench level, one folder per app. Under a single app a Frappe project
  // with hundreds of synced pages would read "No pages yet."
  const address = useSearchParams();
  const app = address.get("app") ?? "";
  const opened = useOpenPage(docsAddress(projectId, app));
  const owner = useDraftOwner();
  const [editing, setEditing] = useState<Editing | null>(null);
  // A page that was just made is open before the web address says so: the person may be typing on in it.
  const [made, setMade] = useState("");
  if (made && opened.id) setMade("");
  const id = opened.id || made;
  /** The audience that was chosen, or "" until then. */
  const [audience, setAudience] = useState("");
  const [busy, setBusy] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null), layout = useRef<HTMLDivElement>(null);
  const [panel, editButton, leaving] = useFocusBack();
  const { data, failed, reload, setData } = useFetched<Doc[]>(`/api/projects/${projectId}/docs?list=1${app ? `&app=${encodeURIComponent(app)}` : ""}`);

  const stamp = data ? docsStamp(data) : undefined;
  const pages = useMemo(() => (data ?? []).filter((d) => !d.imageHash).map((d) => ({ ...d, path: pagePath(d.syncPath) })), [data]);
  const open = pages.find((d) => d.id === id) ?? null;
  /** A page that was begun here and never saved, and the unsaved words of the open one. */
  const begun = useDraft<Edit<Words>>(newPage(projectId, app)).now?.value, unsaved = useDraft(`doc/${id}`).now;
  // A link can lead to a page for the other audience. The open page decides which list is shown.
  const kind = open?.kind ?? (audience || begun?.kind || "dev");
  const chosen = editing?.app === app && editing.id === id ? editing : null;
  // Unsaved words open the editor by themselves.
  const fresh = !id && (!!chosen || begun?.kind === kind);
  const inEditor = fresh || !!unsaved || (!!chosen && !!open);
  const editorKey = chosen?.key ?? (id || "new");
  const docs = pages.filter((d) => d.kind === kind);
  const images = (data ?? []).filter(d=>d.imageHash);
  const imageUrl = (d:Doc) => "/api/projects/"+projectId+"/docs/sync?file="+encodeURIComponent(d.id)+"&version="+encodeURIComponent(d.updatedAt);
  const text = usePageText(open, `/api/docs/${open?.id}`);
  // The connection is back: the list is read again by itself, and so is a page that could not be opened.
  useLive({}, (ev) => { if (ev.lost && text.failed) text.retry(); });

  /** Close the page, and stay with its audience. */
  function close(next = kind) { setAudience(next); setEditing(null); setMade(""); opened.open(""); }

  /** `left`: words were typed since. They are an edit of the saved page now. */
  function saved(page: Doc & PageCopy, from: string, left: boolean) {
    text.keep(page);
    setData((all) => (all?.some((d) => d.id === page.id) ? all.map((d) => (d.id === page.id ? page : d)) : [...(all ?? []), page]));
    // >>> RULE: a late answer closes and opens nothing but the page it is about. The person may be on the Board,
    // or in another page.
    const here = window.location.href === from;
    if (here && !left) leaving();
    if (here && !id) { setMade(page.id); opened.open(page.id); }
    setEditing((now) => (left && here ? { key: editorKey, app, id: page.id } : now?.id === id ? null : now));
    reload();
  }
  /**
   * The open page is deleted, and its own buttons go with it. The next page of the list has the keyboard, or **New page** when none is left (#card1795).
   * >>> WHY its row in the list is given it first: that row is there until the list is read again, and hands on to the row beside it as it goes.
   */
  function handOn() {
    const at = document.activeElement, row = layout.current?.querySelector<HTMLElement>('.docs-pages [aria-current="page"]');
    if (at && at !== document.body && !panel.current?.contains(at)) return;       // the person has gone on
    const to = docs.length > 1 && row ? row : newButton.current;
    if (to) keepFocus(to, newButton);
  }
  async function remove(id: string) {
    const from = window.location.href;
    const reply = await send("DELETE", `/api/docs/${id}?base=${encodeURIComponent(open?.updatedAt || "")}`);
    if (reply.status === 409) { reload(); toast("The page has changed. Review it before deleting.", "error"); return; }
    // 404: somebody else deleted it before. The page is gone, as this person wanted.
    if (!reply.ok && reply.status !== 404) { toast(failure("The page was not deleted.", reply), "error"); return; }
    clearDrafts(owner, `doc/${id}`);
    if (window.location.href === from) { handOn(); close(); }
    reload();
  }

  return (
    <div className="stack">
      {!app && <ProjectSyncPanel id={projectId} shown={stamp} onRefresh={reload}/>}
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={(v) => { close(); window.history.replaceState(null, "", docsAddress(projectId, v)); }} noun="docs" />
        <Dropdown size="sm" width={180} ariaLabel="Audience" value={kind} options={DOC_AUDIENCES} onChange={(v) => close(v)} />
        {data?.length ? <a className="btn btn-sm" href={"/api/projects/" + projectId + "/docs/download?app=" + encodeURIComponent(app)} title="Both audiences in the selected scope">Download ZIP</a> : null}
        <ShareAccess small type="docs" targetId={projectId} app={app} kind={kind} page={open} />
        <span className="cluster push-end">
          {begun && !fresh && <span className="meta">A new page is not saved yet.</span>}
          <button ref={newButton} type="button" className="btn btn-sm btn-primary" onClick={() => { close(begun?.kind); setEditing({ key: `new ${Date.now()}`, app, id: "" }); }}><Plus size={14} aria-hidden /> New page</button>
        </span>
      </div>

      {failed?.stale && <LoadFailed what="The list of pages" {...failed} />}
      <div ref={layout} className="two-pane docs-layout">
        <DocPageList key={JSON.stringify([projectId, app, kind])} pages={data ? docs : undefined} selected={open?.id}
          onSelect={id => { opened.open(id); setEditing(null); }}>
          {kind === "user" && <Screenshots images={images.map(img => ({ name: screenshotPath(img.syncPath), url: imageUrl(img) }))} />}
          {kind === "dev" && !app && docsIndex.files.length > 0 && (
            <details>
              <summary className="link">In the repository ({atMost(docsIndex.files, 500)})</summary>
              <PathTree paths={docsIndex.files} noun="file" />
            </details>
          )}
          {kind === "dev" && !app && docsIndex.undocumentedDirs.length > 0 && (
            <details>
              <summary className="link">Folders with code and no README ({atMost(docsIndex.undocumentedDirs, 200)})</summary>
              <PathTree paths={folderPaths(docsIndex.undocumentedDirs)} noun="folder" />
            </details>
          )}
        </DocPageList>

        <section ref={panel} className="panel" aria-label={inEditor ? "Page editor" : open ? open.title : "Page"}>
          {inEditor ? (
            <PageEditor key={editorKey} projectId={projectId} app={app} id={id} there={wordsOf(kind, text.copy)} version={text.latest ? text.copy?.updatedAt : undefined}
              preview={(content) => rewriteScreenshots({ kind, content, syncPath: open?.syncPath }, images, imageUrl)}
              busy={busy} setBusy={setBusy} onSaved={saved} onStale={reload} onClose={() => { if (open) leaving(); else newButton.current?.focus(); setEditing(null); }}
              onTyped={() => setEditing((now) => (now?.id === id && now.app === app ? now : { key: editorKey, app, id }))}>
              {id && data && !open ? <p role="alert">This page was deleted. Copy your text into a new page.</p>
                : id && (data === null || text.failed) && <div className="stack-sm"><p role="alert">The page could not be read, so your text cannot be saved yet.</p><div><button type="button" className="btn btn-sm" onClick={data ? text.retry : reload}>Try again</button></div></div>}
            </PageEditor>
          ) : open ? (
            <div className="stack">
              <header className="panel-header">
                <h2 className="section-title">{open.title}</h2>
                <span className="cluster">
                  {folderTrail(open.path) && <span className="meta">{folderTrail(open.path)}</span>}
                  <span className="meta">Updated <RelativeTime iso={open.updatedAt} /></span>
                  <button ref={editButton} type="button" className="icon-btn" aria-label="Edit this page" disabled={!text.latest} onClick={() => setEditing({ key: id, app, id })}><Pencil size={14} /></button>
                  <ConfirmButton className="icon-btn" aria-label="Delete this page" question="Delete this page?" confirmLabel="Delete" onConfirm={() => void remove(open.id)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </header>
              <PageText text={text} title={open.title} page={open} pages={pages} opened={opened} value={rewriteScreenshots({ ...open, content: text.copy?.content ?? "" }, images, imageUrl)} />
            </div>
          ) : !data ? (
            failed ? <LoadFailed what="The pages" line {...failed} /> : <Spinner label="Loading the pages" />
          ) : (
            <EmptyState title={docs.length === 0 ? "No pages yet." : "No page selected."}
              body={docs.length === 0 && !app && defaultApp ? "Pages written in the dashboard for one app are in the App menu." : undefined} />
          )}
        </section>
      </div>
    </div>
  );
}

/** One page in the editor, or a new one (`id` is ""). It has a `key` of its own, as `useEdit` asks for. */
function PageEditor({ projectId, app, id, there, version, preview, busy, setBusy, onSaved, onStale, onClose, onTyped, children }: {
  projectId: string; app: string; id: string;
  /** What the server has, and which version of it. No version: the newest text is not here yet. */
  there: Words; version: string | undefined;
  preview: (content: string) => string;
  /** A save is under way, also one that was started before the person looked at another page. */
  busy: boolean; setBusy: (busy: boolean) => void;
  onSaved: (page: Doc & PageCopy, from: string, left: boolean) => void;
  /** The server has a newer text than the one these words began from. */
  onStale: () => void;
  onClose: () => void;
  /** The editor stays open from now on, also when the text is typed back to what is stored. */
  onTyped: () => void;
  /** Why the words cannot be saved now. */
  children?: ReactNode;
}) {
  const edit = useEdit<Words>(id ? `doc/${id}` : newPage(projectId, app), there, !!id && !!version, sameWords);
  const { title, content } = edit.value;
  const type = (part: Partial<Words>) => { edit.type((now) => ({ ...now, ...part })); onTyped(); };

  async function save() {
    const sent = edit.read(), from = window.location.href;
    if (!sent) { onClose(); return; }
    const words = { title: sent.value.title.trim(), content: sent.value.content };
    setBusy(true);
    const reply = id ? await send<Doc & PageCopy>("PATCH", `/api/docs/${id}`, { ...words, base: version })
      : await send<Doc & PageCopy>("POST", `/api/projects/${projectId}/docs`, { ...words, id: sent.id, kind: sent.value.kind, app: app || undefined });
    setBusy(false);
    if (reply.data) {
      onSaved(reply.data, from, !edit.saved(sent, wordsOf(reply.data.kind, reply.data), `doc/${reply.data.id}`));
      return;
    }
    // An earlier save of this new page did arrive, only its answer did not. The page is there, with other words.
    const made = !id && reply.status === 409 ? (await getJson<Doc & PageCopy>(`/api/docs/${sent.id}`, "no-store")).data : null;
    if (made) { edit.saved(null, there, `doc/${made.id}`); onSaved(made, from, true); } else edit.wait();
    if (reply.status === 409) onStale();
    toast(id && reply.status === 404 ? "The page was deleted, so it was not saved. Your text is still here. Copy it into a new page."
      : failure("The page was not saved.", reply), "error");
  }

  return (
    <div className="stack">
      <Field label="Title"><input className="input" value={title} onChange={(e) => type({ title: e.target.value })} /></Field>
      {edit.changed && (
        <OtherText what="the page" onKeep={edit.keep} onUse={edit.discard}>
          <p><strong>{there.title}</strong></p>
          <MarkdownViewer value={preview(there.content)} title={there.title} />
        </OtherText>
      )}
      <MarkdownEditor preview={preview} value={content} onChange={(text) => type({ content: text })} rows={18} placeholder="Markdown. Press / for blocks." projectId={projectId} />
      {children}
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={busy || edit.changed || !title.trim() || (!!id && !version)} onClick={() => void save()}>Save page</button>
        <button type="button" className="btn" onClick={() => { edit.discard(); onClose(); }}>{edit.waiting ? "Discard" : "Cancel"}</button>
        <Unsaved waiting={edit.waiting} kept={edit.kept} />
      </div>
    </div>
  );
}
