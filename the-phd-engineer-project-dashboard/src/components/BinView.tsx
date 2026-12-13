"use client";
import { useEffect, useState } from "react";
import { Trash2, RotateCcw, KanbanSquare, FileText, NotebookPen, ClipboardList, ListTodo, Map as MapIcon, Loader2, Columns3, FolderGit2, Paperclip, HardDrive, Link2 } from "lucide-react";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";
import { fmtTs } from "@/lib/fmt";

/*
  The BIN — everything deleted, restorable.

  >>> RESTORE puts it back EXACTLY where it was: deleting snapshots the entity's raw rows, so
  restoring re-inserts them with their original ids — same lane and position, same parent, same
  project, and its whole history comes back with it. Purging is the only permanent step.
*/

interface Entry {
  id: string; kind: string; entityId: string; projectId: string | null;
  label: string; origin: string | null; deletedBy: string; deletedAt: string;
}

// A kind not listed here (an entry binned by a feature that has since been removed) still shows,
// with the generic bin icon — it must stay visible so it can be deleted for good.
const ICON: Record<string, typeof Trash2> = {
  card: KanbanSquare, board: KanbanSquare, column: Columns3, project: FolderGit2,
  doc: FileText, note: NotebookPen, sop: ClipboardList,
  item: ListTodo, roadmap: MapIcon, asset: Paperclip, drive: HardDrive, connection: Link2,
};

export function BinView() {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => fetch("/api/trash").then((r) => r.json()).then(setEntries).catch(() => setEntries([]));
  useEffect(() => { load(); }, []);

  async function restore(e: Entry) {
    setBusy(e.id);
    const res = await fetch(`/api/trash/${e.id}`, { method: "POST" });
    setBusy(null);
    if (res.ok) { setEntries((p) => (p ?? []).filter((x) => x.id !== e.id)); toast(`Restored “${e.label}” to where it was.`, "success"); return; }
    // The server knows WHY (its parent is gone, its place is taken) — say that, not "could not".
    const why = await res.json().catch(() => null);
    toast(why?.error || "Could not restore that.", "error");
  }
  async function purge(e: Entry) {
    const res = await fetch(`/api/trash/${e.id}`, { method: "DELETE" });
    if (res.ok) { setEntries((p) => (p ?? []).filter((x) => x.id !== e.id)); toast("Permanently deleted.", "success"); }
    else toast("Could not delete it.", "error");
  }
  async function empty() {
    const res = await fetch("/api/trash", { method: "DELETE" });
    if (res.ok) { setEntries([]); toast("Bin emptied.", "success"); }
    else toast("Could not empty the bin.", "error");
  }

  return (
    <div>
      <header style={{ marginBottom: "1.25rem", display: "flex", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Bin</h1>
          <p className="muted" style={{ fontSize: ".85rem" }}>
            Everything you delete lands here. <strong>Restore</strong> puts it back exactly where it was — same board and lane, same project, with its history.
          </p>
        </div>
        {!!entries?.length && (
          <ConfirmButton className="btn btn-ghost" style={{ color: "var(--danger)" }}
            question="Permanently delete everything in the bin? This can't be undone." confirmLabel="Empty bin" onConfirm={empty}>
            <Trash2 size={15} /> Empty bin
          </ConfirmButton>
        )}
      </header>

      {!entries ? <p className="muted" style={{ fontSize: ".85rem" }}>Loading…</p>
        : entries.length === 0 ? (
          <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
            <Trash2 size={28} color="var(--muted)" />
            <p className="muted" style={{ marginTop: ".5rem" }}>The bin is empty — nothing deleted.</p>
          </div>
        ) : (
          <div style={{ display: "grid", gap: ".5rem" }}>
            {entries.map((e) => {
              const Icon = ICON[e.kind] ?? Trash2;
              return (
                <div key={e.id} className="card" style={{ padding: ".7rem .85rem", display: "flex", alignItems: "center", gap: ".7rem", flexWrap: "wrap" }}>
                  <Icon size={16} className="muted" style={{ flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: ".88rem", fontWeight: 550, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.label}</div>
                    <div className="muted" style={{ fontSize: ".72rem", display: "flex", gap: ".4rem", flexWrap: "wrap", alignItems: "center" }}>
                      <span className="chip" style={{ fontSize: ".62rem" }}>{e.kind}</span>
                      {e.origin && <span>from {e.origin}</span>}
                      <span>· deleted {fmtTs(e.deletedAt)}</span>
                    </div>
                  </div>
                  <button className="btn" style={{ padding: ".25rem .6rem", fontSize: ".78rem" }} disabled={busy === e.id} onClick={() => restore(e)}>
                    {busy === e.id ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Restore
                  </button>
                  <ConfirmButton className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".78rem", color: "var(--danger)" }}
                    question="Delete permanently? This can't be undone." confirmLabel="Delete forever" onConfirm={() => purge(e)}>
                    <Trash2 size={13} />
                  </ConfirmButton>
                </div>
              );
            })}
          </div>
        )}
    </div>
  );
}
