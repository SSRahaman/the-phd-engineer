"use client";
import { ShareAccess } from "./ShareAccess";
import { rewriteScreenshots } from "@/lib/docs/images";
import { docsStamp, folderTrail, pagePath, screenshotPath } from "@/lib/docs/pageTree";
import { folderPaths, PathTree, Screenshots } from "./PathTree";
import { ProjectSyncPanel } from "./project/ProjectSyncPanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { DOC_AUDIENCES, DocPageList } from "./DocPageList";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { PageText, useOpenPage, usePageText, type PageCopy } from "./PageText";
import { toast } from "./Toaster";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { useFetched } from "./ui/useFetched";
import { useLive } from "@/lib/useLive";

/*
  Docs — what has been written about the project: pages for the people who build it and pages for
  the people who use it.

  >>> WHY the repository's own .md files are listed by name and not opened: the files are on the
  user's machine and the server never reads it. The index reports which ones exist and which
  folders have none; reading one is a job for the editor or for Claude in the terminal.
*/

interface Doc { id: string; syncPath?:string; imageHash?:string; kind: string; title: string; updatedAt: string }
interface DocsIndex { files: string[]; undocumentedDirs: string[] }
/** >>> RULE: a draft keeps the audience and the app it was started in. Back changes the web address while the
 * editor is open, and the page would be filed where the reader of that address looks for another one. */
interface Draft { key: symbol; id?: string; base?:string; kind: string; app: string; title: string; content: string }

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
  const [draft, setDraft] = useState<Draft | null>(null);
  const onScreen = useRef(draft);
  useEffect(() => { onScreen.current = draft; });
  const app = draft?.app ?? address.get("app") ?? "";
  const opened = useOpenPage(docsAddress(projectId, app));
  const [audience, setAudience] = useState("dev");
  const { data, failed, reload } = useFetched<Doc[]>(`/api/projects/${projectId}/docs?list=1${app ? `&app=${encodeURIComponent(app)}` : ""}`);
  const [busy, setBusy] = useState(false);

  const stamp = data ? docsStamp(data) : undefined;
  const pages = useMemo(() => (data ?? []).filter((d) => !d.imageHash).map((d) => ({ ...d, path: pagePath(d.syncPath) })), [data]);
  const open = pages.find((d) => d.id === opened.id) ?? null;
  // A link can lead to a page for the other audience. The open page decides which list is shown.
  const kind = draft?.kind ?? open?.kind ?? audience;
  const docs = pages.filter((d) => d.kind === kind);
  const images = (data ?? []).filter(d=>d.imageHash);
  const imageUrl = (d:Doc) => "/api/projects/"+projectId+"/docs/sync?file="+encodeURIComponent(d.id)+"&version="+encodeURIComponent(d.updatedAt);
  const text = usePageText(open, `/api/docs/${open?.id}`);
  // The connection is back: the list is read again by itself, and so is a page that could not be opened.
  useLive({}, (ev) => { if (ev.lost && text.failed) text.retry(); });

  /** Close the page, and stay with its audience. */
  function close(next = kind) { setAudience(next); setDraft(null); opened.open(""); }

  async function save() {
    if (!draft || !draft.title.trim()) return;
    const from = window.location.href;
    setBusy(true);
    const res = await fetch(draft.id ? `/api/docs/${draft.id}` : `/api/projects/${projectId}/docs`, {
      method: draft.id ? "PATCH" : "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, base:draft.base, title: draft.title.trim(), content: draft.content, ...(draft.id ? {} : { app: draft.app || undefined }) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 409) { reload(); toast("A newer copy exists. Copy your edits, then reopen the page to merge them.", "error"); return; }
    if (!res?.ok) { toast("The page was not saved. Check the connection and try again.", "error"); return; }
    const saved = (await res.json().catch(() => null)) as (Doc & PageCopy) | null;
    // >>> RULE: a late answer closes and opens nothing but the text it is about. The person may be on the Board,
    // or in another draft. What they typed here after pressing Save stays, now as an edit of the saved page.
    const same = onScreen.current === draft;
    setDraft((now) => (now === draft ? null : now?.key === draft.key && saved?.id ? { ...now, id: saved.id, base: saved.updatedAt } : now));
    if (saved?.id) {
      text.keep(saved);
      if (same && window.location.href === from) opened.open(saved.id);
    }
    reload();
  }
  async function remove(id: string) {
    const from = window.location.href;
    const res = await fetch(`/api/docs/${id}?base=${encodeURIComponent(open?.updatedAt || "")}`, { method: "DELETE" }).catch(() => null);
    if (res?.status === 409) { reload(); toast("The page has changed. Review it before deleting.", "error"); return; }
    if (!res?.ok) { toast("The page was not deleted. Try again.", "error"); return; }
    if (window.location.href === from) close();
    reload();
  }

  return (
    <div className="stack">
      {!app && <ProjectSyncPanel key={stamp} id={projectId} shown={stamp} onRefresh={reload}/>}
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={(v) => { close(); window.history.replaceState(null, "", docsAddress(projectId, v)); }} noun="docs" />
        <Dropdown size="sm" width={180} ariaLabel="Audience" value={kind} options={DOC_AUDIENCES} onChange={(v) => close(v)} />
        {data?.length ? <a className="btn btn-sm" href={"/api/projects/" + projectId + "/docs/download?app=" + encodeURIComponent(app)} title="Both audiences in the selected scope">Download ZIP</a> : null}
        <ShareAccess type="docs" targetId={projectId} app={app} kind={kind} page={open} />
        <button type="button" className="btn btn-sm btn-primary push-end" onClick={() => { close(); setDraft({ key: Symbol(), kind, app, title: "", content: "" }); }}><Plus size={14} aria-hidden /> New page</button>
      </div>

      {failed?.stale && <LoadFailed what="The list of pages" {...failed} />}
      <div className="two-pane docs-layout">
        <DocPageList key={JSON.stringify([projectId, app, kind])} pages={data ? docs : undefined} selected={open?.id}
          onSelect={id => { opened.open(id); setDraft(null); }}>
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

        <section className="panel" aria-label={draft ? "Page editor" : open ? open.title : "Page"}>
          {draft ? (
            <div className="stack">
              <Field label="Title"><input className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
              <MarkdownEditor preview={(content) => rewriteScreenshots({ kind, content, syncPath: docs.find(d => d.id === draft.id)?.syncPath }, images, imageUrl)} value={draft.content} onChange={(content) => setDraft({ ...draft, content })} rows={18} placeholder="Markdown. Press / for blocks." projectId={projectId} />
              <div className="cluster">
                <button type="button" className="btn btn-primary" disabled={busy || !draft.title.trim()} onClick={() => void save()}>Save page</button>
                <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>
              </div>
            </div>
          ) : open ? (
            <div className="stack">
              <header className="panel-header">
                <h2 className="section-title">{open.title}</h2>
                <span className="cluster">
                  {folderTrail(open.path) && <span className="meta">{folderTrail(open.path)}</span>}
                  <span className="meta">Updated <RelativeTime iso={open.updatedAt} /></span>
                  <button type="button" className="icon-btn" aria-label="Edit this page" disabled={!text.latest} onClick={() => { if (text.copy) setDraft({ key: Symbol(), id: open.id, base:text.copy.updatedAt, kind: open.kind, app, title: text.copy.title, content: text.copy.content }); }}><Pencil size={14} /></button>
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
