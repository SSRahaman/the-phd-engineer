"use client";
import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { renderMarkdown } from "@/lib/markdown";
import { AppScopePicker, useBenchApps } from "./AppScope";
import { ConfirmButton } from "./ConfirmButton";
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

interface Doc { id: string; kind: string; title: string; content: string; updatedAt: string }
interface DocsIndex { files: string[]; undocumentedDirs: string[] }
interface Draft { id?: string; title: string; content: string }

const KINDS = [{ value: "dev", label: "For developers" }, { value: "user", label: "For users" }];

export function DocsTab({ projectId, docsIndex, defaultApp }: { projectId: string; docsIndex: DocsIndex; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const [kind, setKind] = useState("dev");
  const { data, reload } = useFetched<Doc[]>(`/api/projects/${projectId}/docs${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const docs = (data ?? []).filter((d) => d.kind === kind);
  const open = docs.find((d) => d.id === openId) ?? null;

  async function save() {
    if (!draft || !draft.title.trim()) return;
    setBusy(true);
    const res = await fetch(draft.id ? `/api/docs/${draft.id}` : `/api/projects/${projectId}/docs`, {
      method: draft.id ? "PATCH" : "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, title: draft.title.trim(), content: draft.content, ...(draft.id ? {} : { app: app || undefined }) }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast("The page was not saved. Check the connection and try again.", "error"); return; }
    const saved = (await res.json().catch(() => null)) as Doc | null;
    setDraft(null);
    if (saved?.id) setOpenId(saved.id);
    reload();
  }
  async function remove(id: string) {
    const res = await fetch(`/api/docs/${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) { toast("The page was not deleted. Try again.", "error"); return; }
    setOpenId(null);
    reload();
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={(v) => { setApp(v); setOpenId(null); setDraft(null); }} noun="docs" />
        <Dropdown size="sm" width={180} ariaLabel="Audience" value={kind} options={KINDS} onChange={(v) => { setKind(v); setOpenId(null); setDraft(null); }} />
        <button type="button" className="btn btn-sm btn-primary push-end" onClick={() => { setDraft({ title: "", content: "" }); setOpenId(null); }}><Plus size={14} aria-hidden /> New page</button>
      </div>

      <div className="two-pane">
        <div className="stack">
          {docs.length === 0 ? <p className="muted">No pages yet.</p> : (
            <ul className="list card">
              {docs.map((d) => (
                <li key={d.id} className={`row${open?.id === d.id ? " is-selected" : ""}`}>
                  <span className="row-main">
                    <button type="button" className="row-title row-link truncate" aria-current={open?.id === d.id ? "true" : undefined} onClick={() => { setOpenId(d.id); setDraft(null); }}>{d.title}</button>
                    <span className="row-meta"><RelativeTime iso={d.updatedAt} /></span>
                  </span>
                </li>
              ))}
            </ul>
          )}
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
        </div>

        <section className="panel" aria-label={draft ? "Page editor" : open ? open.title : "Page"}>
          {draft ? (
            <div className="stack">
              <Field label="Title"><input className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
              <MarkdownEditor value={draft.content} onChange={(content) => setDraft({ ...draft, content })} rows={18} placeholder="Markdown. Press / for blocks." projectId={projectId} />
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
                  <button type="button" className="icon-btn" aria-label="Edit this page" onClick={() => setDraft({ id: open.id, title: open.title, content: open.content })}><Pencil size={14} /></button>
                  <ConfirmButton className="icon-btn" aria-label="Delete this page" question="Delete this page?" confirmLabel="Delete" onConfirm={() => void remove(open.id)}><Trash2 size={14} /></ConfirmButton>
                </span>
              </header>
              <div className="phd-rich" dangerouslySetInnerHTML={{ __html: renderMarkdown(open.content) }} />
            </div>
          ) : (
            <EmptyState title={docs.length === 0 ? "No pages yet." : "No page selected."} />
          )}
        </section>
      </div>
    </div>
  );
}
