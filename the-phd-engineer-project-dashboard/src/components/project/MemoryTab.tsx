"use client";
import { useRef, useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { MemoryEntry } from "@/lib/store/types";
import { useLive } from "@/lib/useLive";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { MarkdownEditor } from "../MarkdownEditor";
import { toast } from "../Toaster";
import { Unsaved } from "../Unsaved";
import { addWords, useDraft } from "../useDraft";
import { failure, send as request } from "../board/api";
import { actorName } from "../board/model";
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
  // A new entry stays in this browser until it is added (docs/drafts.md).
  const words = useDraft<{ text: string }>(`project/${projectId}/memory${app && `?${app}`}`);
  const form = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => { kept.reload(); removed.reload(); };
  useLive({ areas: ["memory"], projectId }, reload);   // what Claude learned meanwhile, as in Activity (#card1675)

  async function send(url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<boolean> {
    setBusy(true);
    const reply = await request(method, url, body);
    setBusy(false);
    if (!reply.ok) { toast(failure("That was not saved.", reply), "error"); return false; }
    reload();
    return true;
  }
  const add = () => addWords(words, form.current, (sent) => send(base, "POST", { content: sent.text.trim(), app: app || undefined }));

  const entries = kept.data ?? [];
  const gone = removed.data ?? [];
  return (
    <div className="stack">
      {apps.length > 0 && <div className="toolbar"><AppScopePicker apps={apps} value={app} onChange={setApp} noun="memory" /></div>}

      <section ref={form} className="panel stack-sm" aria-labelledby="memory-add" data-empty={!words.now?.text || undefined}>
        <h2 id="memory-add" className="section-title">New entry</h2>
        <MarkdownEditor key={app} value={words.now?.text ?? ""} onChange={(text) => words.set(text ? { text } : null)} rows={6} placeholder="A fact that is not obvious from the code" projectId={projectId} />
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={busy || !words.now?.text.trim()} onClick={() => void add()}><Plus size={14} aria-hidden /> Add to memory</button>
          <Unsaved waiting={words.waiting} kept={words.kept} onDiscard={() => words.set(null)} />
        </div>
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
                <span className="row-meta"><span>{actorName(m.author, m.person)}</span><RelativeTime iso={m.createdAt} /></span>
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
