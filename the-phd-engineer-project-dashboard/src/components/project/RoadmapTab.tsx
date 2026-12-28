"use client";
import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { RoadmapItem } from "@/lib/store/types";
import { useLive } from "@/lib/useLive";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { Unsaved } from "../Unsaved";
import { addWords, useDraft } from "../useDraft";
import { failure, send as request } from "../board/api";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  Roadmap — what is planned, under way and done, at the level of features rather than cards.

  >>> WHY a status picker on each row instead of three drag columns: the board is where work is
  dragged. This is a short list that is re-read more often than it is reordered, and a picker
  works the same with a thumb, a mouse and a keyboard.
*/

const STATUSES = [
  { value: "planned", label: "Planned" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
];

export function RoadmapTab({ projectId, defaultApp }: { projectId: string; defaultApp?: string | null }) {
  const apps = useBenchApps(projectId);
  const [app, setApp] = useState(defaultApp ?? "");
  const base = `/api/projects/${projectId}/roadmap`;
  const { data, failed, reload } = useFetched<RoadmapItem[]>(`${base}${app ? `?app=${encodeURIComponent(app)}` : ""}`);
  // A new item stays in this browser until it is added (docs/drafts.md).
  const words = useDraft<{ text: string }>(`project/${projectId}/roadmap${app && `?${app}`}`);
  const form = useRef<HTMLFormElement>(null), field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  useLive({ areas: ["roadmap"], projectId }, reload);   // what Claude planned or finished meanwhile, as in Memory (#card1721)

  async function send(url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<boolean> {
    setBusy(true);
    const reply = await request(method, url, body);
    setBusy(false);
    if (!reply.ok) { toast(failure("That was not saved.", reply), "error"); return false; }
    reload();
    return true;
  }
  const add = () => addWords(words, form.current, (sent) => send(base, "POST", { title: sent.text.trim(), app: app || undefined }));

  const items = data ?? [];
  return (
    <div className="stack">
      <form ref={form} className="toolbar" onSubmit={(e) => { e.preventDefault(); if (!busy) void add(); }}>
        {apps.length > 0 && <AppScopePicker apps={apps} value={app} onChange={setApp} noun="roadmap" />}
        <input ref={field} className="input grow form-narrow" aria-label="New roadmap item" placeholder="A feature or milestone" value={words.now?.text ?? ""} onChange={(e) => words.set(e.target.value ? { text: e.target.value } : null)} />
        <button type="submit" className="btn btn-primary" disabled={busy || !words.now?.text.trim()}><Plus size={14} aria-hidden /> Add item</button>
      </form>
      {/* Its own row: beside the field it leaves a phone no room for the words. */}
      {(words.waiting || !words.kept) && <div className="cluster"><Unsaved waiting={words.waiting} kept={words.kept} onDiscard={() => words.set(null)} /></div>}

      {data === undefined && <Spinner label="Loading the roadmap" />}
      {failed && <LoadFailed what="The roadmap" {...failed} />}
      {data?.length === 0 && <div className="panel"><EmptyState title="Nothing on the roadmap yet." /></div>}

      {STATUSES.map((s) => {
        const rows = items.filter((r) => r.status === s.value);
        if (rows.length === 0) return null;
        return (
          <section key={s.value} className="stack-sm" aria-labelledby={`roadmap-${s.value}`}>
            <h2 id={`roadmap-${s.value}`} className="section-title">{s.label} <span className="count">{rows.length}</span></h2>
            <ul className="list card">
              {rows.map((r) => (
                <li key={r.id} className="row">
                  <span className="row-main">
                    <span className="row-title">{r.title}</span>
                    {r.detail && <span className="row-meta">{r.detail}</span>}
                  </span>
                  <span className="row-end is-inline">
                    <Dropdown size="sm" ariaLabel={`Status of ${r.title}`} value={r.status} options={STATUSES} disabled={busy}
                      onChange={(status) => void send(`/api/roadmap/${r.id}`, "PATCH", { status })} />
                    <ConfirmButton className="icon-btn" aria-label={`Delete ${r.title}`} question="Delete this item?" confirmLabel="Delete" orElse={field} onConfirm={() => void send(`/api/roadmap/${r.id}`, "DELETE")}><Trash2 size={14} /></ConfirmButton>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
