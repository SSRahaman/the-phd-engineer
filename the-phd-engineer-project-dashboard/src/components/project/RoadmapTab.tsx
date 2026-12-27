"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { RoadmapItem } from "@/lib/store/types";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { ConfirmButton } from "../ConfirmButton";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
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
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast("That was not saved. Check the connection and try again.", "error"); return false; }
    reload();
    return true;
  }
  async function add() {
    if (!title.trim()) return;
    if (await send(base, "POST", { title: title.trim(), app: app || undefined })) setTitle("");
  }

  const items = data ?? [];
  return (
    <div className="stack">
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        {apps.length > 0 && <AppScopePicker apps={apps} value={app} onChange={setApp} noun="roadmap" />}
        <input className="input grow form-narrow" aria-label="New roadmap item" placeholder="A feature or milestone" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={busy || !title.trim()}><Plus size={14} aria-hidden /> Add item</button>
      </form>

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
                    <ConfirmButton className="icon-btn" aria-label={`Delete ${r.title}`} question="Delete this item?" confirmLabel="Delete" onConfirm={() => void send(`/api/roadmap/${r.id}`, "DELETE")}><Trash2 size={14} /></ConfirmButton>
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
