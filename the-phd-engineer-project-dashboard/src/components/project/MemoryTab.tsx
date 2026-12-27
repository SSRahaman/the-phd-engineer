"use client";
import { useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { MemoryEntry } from "@/lib/store/types";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { MarkdownEditor } from "../MarkdownEditor";
import { toast } from "../Toaster";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  Memory — the facts about this project that are not written in its code.

  >>> Removing an entry is SOFT: it moves to "Removed", where it can be restored. That is why the
  remove button does not ask first; a confirmation in front of an undoable action is noise.
*/

export function MemoryTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const base = `/api/projects/${projectId}/memory`;
  const kept = useFetched<MemoryEntry[]>(`${base}${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  const removed = useFetched<MemoryEntry[]>(`${base}?trash=1`);
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = () => { kept.reload(); removed.reload(); };

  async function send(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast("That was not saved. Check the connection and try again.", "error"); return false; }
    reload();
    return true;
  }
  async function add() {
    if (!content.trim()) return;
    if (await send(base, "POST", { content: content.trim(), app: app || undefined })) setContent("");
  }

  const entries = kept.data ?? [];
  const gone = removed.data ?? [];
  return (
    <div className="stack">
      {apps.length > 0 && <div className="toolbar"><AppScopePicker apps={apps} value={app} onChange={setApp} noun="memory" /></div>}

      <section className="panel stack-sm" aria-labelledby="memory-add" data-empty={!content || undefined}>
        <h2 id="memory-add" className="section-title">New entry</h2>
        <MarkdownEditor value={content} onChange={setContent} rows={6} placeholder="A fact that is not obvious from the code" projectId={projectId} />
        <div><button type="button" className="btn btn-primary" disabled={busy || !content.trim()} onClick={() => void add()}><Plus size={14} aria-hidden /> Add to memory</button></div>
      </section>

      {kept.data === undefined && <Spinner label="Loading memory" />}
      {kept.failed && <LoadFailed what="The memory" {...kept.failed} onRetry={reload} />}
      {kept.data?.length === 0 && <div className="panel"><EmptyState title="Nothing in memory yet." /></div>}
      {entries.length > 0 && (
        <ul className="list card">
          {entries.map((m) => (
            <li key={m.id} className="row is-top">
              <div className="row-main">
                <MarkdownViewer value={m.content} rich className="scroll-box" />
                <span className="row-meta"><span>{m.author}</span><RelativeTime iso={m.createdAt} /></span>
              </div>
              <span className="row-end is-inline">
                <button type="button" className="icon-btn" aria-label="Remove this entry" disabled={busy} onClick={() => void send(`/api/memory/${m.id}`, "DELETE")}><Trash2 size={14} /></button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {removed.failed && !kept.failed && <LoadFailed what="The removed entries" line {...removed.failed} />}
      {gone.length > 0 && (
        <details>
          <summary className="link">Removed ({gone.length})</summary>
          <ul className="list card">
            {gone.map((m) => (
              <li key={m.id} className="row is-top">
                <div className="row-main">
                  <MarkdownViewer value={m.content} rich className="scroll-box muted" />
                  {m.deletedAt && <span className="row-meta">Removed <RelativeTime iso={m.deletedAt} /></span>}
                </div>
                <span className="row-end is-inline">
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void send(`/api/memory/${m.id}/revive`, "POST")}><RotateCcw size={13} aria-hidden /> Restore</button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
