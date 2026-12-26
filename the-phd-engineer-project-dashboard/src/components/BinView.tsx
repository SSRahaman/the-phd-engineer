"use client";
import { useCallback, useRef, useState } from "react";
import type { TrashEntry } from "@/lib/store/types";
import { useLive } from "@/lib/useLive";
import { usePageShown } from "@/lib/useRefresh";
import { plural } from "@/lib/fmt";
import { actorName } from "./board/model";
import { ConfirmButton } from "./ConfirmButton";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { EmptyState } from "./ui/EmptyState";
import { PageHeader } from "./ui/PageHeader";
import { RelativeTime } from "./ui/RelativeTime";

/*
  The Bin — everything deleted, restorable.

  >>> RESTORE puts a thing back EXACTLY where it was: deleting snapshots its rows, so restoring
  re-inserts them with their original ids — same lane and position, same project, and its whole
  history comes back with it. "Delete forever" and "Empty bin" are the only permanent steps, and
  both are two-step.

  >>> Live: another device (or Claude) deleting or restoring something re-reads the list.
*/

type Entry = Omit<TrashEntry, "kind"> & { kind: string };

// A kind not listed here (binned by a feature that has since been removed) still shows, under its
// stored name — it must stay visible so it can be deleted for good.
const KIND: Record<string, string> = {
  card: "Card", board: "Board", column: "Lane", project: "Project", doc: "Doc", note: "Note", sop: "SOP step",
  item: "Item", roadmap: "Roadmap item", asset: "Asset", drive: "Drive file", connection: "Connection",
};

export function BinView({ initial }: { initial: Entry[] }) {
  const [entries, setEntries] = useState<Entry[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const res = await fetch("/api/trash", { cache: "no-store" }).catch(() => null);
    if (!res?.ok || mine !== seq.current) return;
    setEntries((await res.json()) as Entry[]);
  }, []);
  useLive({ areas: ["trash"] }, () => void load());
  usePageShown(initial, (kept) => { if (kept) void load(); });

  const drop = (id: string) => setEntries((list) => list.filter((e) => e.id !== id));

  async function restore(e: Entry) {
    setBusy(e.id);
    const res = await fetch(`/api/trash/${e.id}`, { method: "POST" }).catch(() => null);
    setBusy(null);
    if (res?.ok) { drop(e.id); toast(`${e.label} was restored to where it was.`, "success"); return; }
    // The server knows WHY (its board is gone, its place is taken) — say that.
    const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
    toast(why || "It was not restored. Check the connection and try again.", "error");
  }
  async function purge(e: Entry) {
    setBusy(e.id);
    const res = await fetch(`/api/trash/${e.id}`, { method: "DELETE" }).catch(() => null);
    setBusy(null);
    if (res?.ok) { drop(e.id); toast(`${e.label} was deleted for good.`, "success"); }
    else toast("It was not deleted. Check the connection and try again.", "error");
  }
  async function empty() {
    const res = await fetch("/api/trash", { method: "DELETE" }).catch(() => null);
    if (res?.ok) { setEntries([]); toast("The Bin was emptied.", "success"); }
    else toast("The Bin was not emptied. Check the connection and try again.", "error");
  }

  return (
    <div className="page">
      <PageHeader
        title="Bin"
        meta={entries.length > 0 ? `${plural(entries.length, "item")}. Restoring puts an item back where it was.` : undefined}
        actions={entries.length > 0 && (
          <ConfirmButton className="btn btn-danger" question="Delete everything in the Bin for good?" confirmLabel="Empty bin" onConfirm={() => void empty()}>
            Empty bin
          </ConfirmButton>
        )}
      />
      {entries.length === 0 ? (
        <div className="panel"><EmptyState title="The Bin is empty." body="Deleted cards, projects and files are kept here until you delete them for good." /></div>
      ) : (
        <ul className="list card">
          {entries.map((e) => (
            <li key={e.id} className="row">
              <span className="row-main">
                <span className="row-title">{e.label}</span>
                <span className="row-meta">
                  <Badge>{KIND[e.kind] ?? e.kind}</Badge>
                  {e.origin && <span>{e.origin}</span>}
                  <span>Deleted by {actorName(e.deletedBy)}</span>
                  <RelativeTime iso={e.deletedAt} />
                </span>
              </span>
              <span className="row-end">
                <button type="button" className="btn btn-sm" disabled={busy === e.id} onClick={() => void restore(e)}>Restore</button>
                <ConfirmButton className="btn btn-sm btn-ghost btn-danger" question="Delete for good?" confirmLabel="Delete forever" disabled={busy === e.id}
                  onConfirm={() => void purge(e)} aria-label={`Delete ${e.label} forever`}>
                  Delete forever
                </ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
