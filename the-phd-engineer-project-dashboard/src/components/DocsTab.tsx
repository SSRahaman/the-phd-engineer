"use client";
import { ShareAccess } from "./ShareAccess";
import { rewriteScreenshots } from "@/lib/docs/images";
import { ProjectSyncPanel } from "./project/ProjectSyncPanel";
import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
import { DOC_AUDIENCES, DocPageList } from "./DocPageList";
import { Dropdown } from "./Dropdown";
import { MarkdownEditor } from "./MarkdownEditor";
import { toast } from "./Toaster";
import { EmptyState } from "./ui/EmptyState";
import { Field } from "./ui/Field";
import { RelativeTime } from "./ui/RelativeTime";
import { useFetched } from "./ui/useFetched";

/*
  Docs — what has been written about the project: pages for the people who build it and pages for
  the people who use it.

  >>> WHY the repository's own .md files are listed by name and not opened: the files are on the
  user's machine and the server never reads it. The index reports which ones exist and which
  folders have none; reading one is a job for the editor or for Claude in the terminal.
*/

interface Doc { id: string; syncPath?:string; imageHash?:string; kind: string; title: string; content: string; updatedAt: string }
interface DocsIndex { files: string[]; undocumentedDirs: string[] }
interface Draft { id?: string; base?:string; title: string; content: string }

export function DocsTab({ projectId, docsIndex, defaultApp }: { projectId: string; docsIndex: DocsIndex; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const [kind, setKind] = useState("dev");
  const { data, reload } = useFetched<Doc[]>(`/api/projects/${projectId}/docs${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const docs = (data ?? []).filter((d) => d.kind === kind && !d.imageHash);
  const images = (data ?? []).filter(d=>d.imageHash);
  const imageUrl = (d:Doc) => "/api/projects/"+projectId+"/docs/sync?file="+encodeURIComponent(d.id)+"&version="+encodeURIComponent(d.updatedAt);
  const pageMarkdown = (page: Doc) => rewriteScreenshots(page, images, imageUrl);
  const open = docs.find((d) => d.id === openId) ?? null;

  async function save() {
    if (!draft || !draft.title.trim()) return;
    setBusy(true);
    const res = await fetch(draft.id ? `/api/docs/${draft.id}` : `/api/projects/${projectId}/docs`, {
      method: draft.id ? "PATCH" : "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, base:draft.base, title: draft.title.trim(), content: draft.content, ...(draft.id ? {} : { app: app || undefined }) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.status === 409) { reload(); toast("A newer copy exists. Copy your edits, then reopen the page to merge them.", "error"); return; }
    if (!res?.ok) { toast("The page was not saved. Check the connection and try again.", "error"); return; }
    const saved = (await res.json().catch(() => null)) as Doc | null;
    setDraft(null);
    if (saved?.id) setOpenId(saved.id);
    reload();
  }
  async function remove(id: string) {
    const res = await fetch(`/api/docs/${id}?base=${encodeURIComponent(open?.updatedAt || "")}`, { method: "DELETE" }).catch(() => null);
    if (res?.status === 409) { reload(); toast("The page has changed. Review it before deleting.", "error"); return; }
    if (!res?.ok) { toast("The page was not deleted. Try again.", "error"); return; }
    setOpenId(null);
    reload();
  }

  return (
    <div className="stack">
      {!app && <ProjectSyncPanel key={data?.map(d=>d.updatedAt).join()} id={projectId} onRefresh={reload}/>}
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={(v) => { setApp(v); setOpenId(null); setDraft(null); }} noun="docs" />
        <Dropdown size="sm" width={180} ariaLabel="Audience" value={kind} options={DOC_AUDIENCES} onChange={(v) => { setKind(v); setOpenId(null); setDraft(null); }} />
        {data?.length ? <a className="btn btn-sm" href={"/api/projects/" + projectId + "/docs/download?app=" + encodeURIComponent(app)} title="Both audiences in the selected scope">Download ZIP</a> : null}
        <ShareAccess type="docs" targetId={projectId} app={app} kind={kind} page={open} />
        <button type="button" className="btn btn-sm btn-primary push-end" onClick={() => { setDraft({ title: "", content: "" }); setOpenId(null); }}><Plus size={14} aria-hidden /> New page</button>
      </div>

      <div className="two-pane docs-layout">
        <DocPageList key={JSON.stringify([projectId, app, kind])} pages={docs} selected={open?.id}
          onSelect={id => { setOpenId(id); setDraft(null); }}>
          {kind === "user" && images.length > 0 && <details>
            <summary className="link">Screen shots ({images.length})</summary>
            <ul className="list">{images.map(img=><li className="row" key={img.id}><a className="link" href={imageUrl(img)} target="_blank" rel="noreferrer">{img.syncPath?.split("/").slice(2).join("/")}</a></li>)}</ul>
          </details>}
          {kind === "dev" && !app && docsIndex.files.length > 0 && (
            <details>
              <summary className="link">In the repository ({docsIndex.files.length})</summary>
              <ul className="mono-list scroll-box">{docsIndex.files.map((f) => <li key={f}>{f}</li>)}</ul>
            </details>
          )}
          {kind === "dev" && !app && docsIndex.undocumentedDirs.length > 0 && (
            <details>
              <summary className="link">Folders with code and no README ({docsIndex.undocumentedDirs.length})</summary>
              <ul className="mono-list scroll-box">{docsIndex.undocumentedDirs.map((d) => <li key={d}>{d}</li>)}</ul>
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
                  <span className="meta">Updated <RelativeTime iso={open.updatedAt} /></span>
                  <button type="button" className="icon-btn" aria-label="Edit this page" onClick={() => setDraft({ id: open.id, base:open.updatedAt, title: open.title, content: open.content })}><Pencil size={14} /></button>
                  <ConfirmButton className="icon-btn" aria-label="Delete this page" question="Delete this page?" confirmLabel="Delete" onConfirm={() => void remove(open.id)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </header>
              <MarkdownViewer title={open.title} value={pageMarkdown(open)} />
            </div>
          ) : (
            <EmptyState title={docs.length === 0 ? "No pages yet." : "No page selected."} />
          )}
        </section>
      </div>
    </div>
  );
}
