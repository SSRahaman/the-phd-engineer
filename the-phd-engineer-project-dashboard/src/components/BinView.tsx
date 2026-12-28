"use client";
import { useState } from "react";
import type { BinEntry } from "@/lib/bin";
import type { Restored } from "@/lib/store/types";
import { useLive } from "@/lib/useLive";
import { usePageShown } from "@/lib/useRefresh";
import { plural } from "@/lib/fmt";
import { LONG_MS, refusal, send } from "./board/api";
import { actorName } from "./board/model";
import { ConfirmButton } from "./ConfirmButton";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { EmptyState } from "./ui/EmptyState";
import { LoadFailed } from "./ui/LoadFailed";
import { PageHeader } from "./ui/PageHeader";
import { RelativeTime } from "./ui/RelativeTime";
import { useFetched } from "./ui/useFetched";

/*
  The Bin — everything deleted, restorable.

  >>> RESTORE puts a thing back EXACTLY where it was: deleting snapshots its rows, so restoring
  re-inserts them with their original ids — same lane and position, same project, and its whole
  history comes back with it. "Delete forever" and "Empty bin" are the only permanent steps, and
  both are two-step.

  >>> Live: another device (or Claude) deleting or restoring something re-reads the list.
*/

type Entry = Omit<BinEntry, "kind"> & { kind: string; /** Restored or deleted for good since the list was read. */ gone?: true };

// A kind not listed here (binned by a feature that has since been removed) still shows, under its
// stored name — it must stay visible so it can be deleted for good.
const KIND: Record<string, string> = {
  card: "Card", board: "Board", column: "Lane", project: "Project", doc: "Doc", note: "Note", sop: "SOP step",
  item: "Item", roadmap: "Roadmap item", asset: "Asset", drive: "Drive", connection: "Connection",
};

/** `most`: how many entries the server sends. With as many there can be older ones. */
export function BinView({ initial, most }: { initial: Entry[]; most: number }) {
  const { data, failed, reload, setData } = useFetched<Entry[]>("/api/trash", initial);
  const entries = (data ?? []).filter((e) => !e.gone), older = (data?.length ?? 0) >= most;
  // >>> WHY a set: each row waits for its own answer. With one place, Restore on a second row freed the first, and another
  // press there ended in "is no longer in the Bin", although all had gone well.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [emptying, setEmptying] = useState(false);
  useLive({ areas: ["trash"] }, reload);
  usePageShown(initial, (kept) => { if (kept) reload(); });

  // >>> RULE: a project that is deleted for good takes along what was deleted before it (`forgetProject`), so those rows go too.
  // Nothing reads the list again by itself, and Restore on such a row would find nothing.
  const olderOf = (e: Entry) => (e.kind === "project" ? entries.filter((x) => x.projectId === e.entityId) : []);
  /** Restoring such an entry is refused: its project has to come back first. */
  const projectInBin = (e: Entry) => entries.some((x) => x.kind === "project" && x.entityId === e.projectId);
  const drop = (...those: Entry[]) => setData((list) => (list ?? []).map((e) => (those.some((x) => x.id === e.id) ? { ...e, gone: true } : e)));

  const notThere = (e: Entry) => { drop(e); toast(`${e.label} is no longer in the Bin. It was restored or deleted for good meanwhile.`, "error"); };

  const wait = (id: string) => setBusy((now) => new Set(now).add(id));
  const free = (id: string) => setBusy((now) => new Set([...now].filter((x) => x !== id)));

  async function restore(e: Entry) {
    wait(e.id);
    const reply = await send<{ restored?: Restored }>("POST", `/api/trash/${e.id}`, undefined, LONG_MS);
    free(e.id);
    if (reply.ok) {
      const { as, atTop } = reply.data?.restored ?? {};
      drop(e);
      toast(`${e.label} was restored ${atTop ? "to the top of the Drive, because its folder was deleted for good" : "to where it was"}.${as ? ` Its name is taken there, so it is called ${as} now.` : ""}`, "success");
      return;
    }
    if (reply.status === 404) return notThere(e);
    // The server knows WHY (its board is gone, its place is taken) — say that.
    toast(refusal("It was not restored.", reply), "error");
  }
  async function purge(e: Entry) {
    wait(e.id);
    const reply = await send("DELETE", `/api/trash/${e.id}`, undefined, LONG_MS);
    free(e.id);
    if (reply.ok) {
      const along = olderOf(e);
      drop(e, ...along);
      toast(`${e.label} was deleted for good${along.length ? `, with ${plural(along.length, "item")} that you deleted in it before` : ""}.`, "success");
    }
    else if (reply.status === 404) notThere(e);
    else toast(refusal("It was not deleted.", reply), "error");
  }
  async function empty() {
    setEmptying(true);
    const reply = await send<{ left?: number }>("DELETE", "/api/trash", undefined, LONG_MS), left = reply.data?.left ?? 0;
    setEmptying(false);
    if (reply.ok && left) { reload(); toast(`The Bin was emptied, except for ${plural(left, "item")} that ${left === 1 ? "is" : "are"} not completely deleted or restored. Choose Delete forever ${left === 1 ? "beside it" : "beside one"} to see why.`, "warning"); }
    else if (reply.ok) { setData([]); toast("The Bin was emptied.", "success"); }
    else toast(refusal("The Bin was not emptied.", reply), "error");
  }

  return (
    <div className="page">
      <PageHeader
        title="Bin"
        meta={entries.length > 0 ? `${older ? "The newest " : ""}${plural(entries.length, "item")}. Restoring puts an item back where it was.${older ? " To see older ones, delete some of these for good and load the page again." : ""}` : undefined}
        actions={entries.length > 0 && (
          <ConfirmButton className="btn btn-danger" question="Delete everything in the Bin for good?" confirmLabel="Empty bin" disabled={emptying} onConfirm={() => void empty()}>
            {emptying ? "Emptying" : "Empty bin"}
          </ConfirmButton>
        )}
      />
      {failed && <LoadFailed what="The Bin" {...failed} />}
      {entries.length === 0 ? (
        <div className="panel"><EmptyState title="The Bin is empty." body="Deleted cards, projects and files are kept here, so that you can restore them. Settings → Files says for how long." /></div>
      ) : (
        <ul className="list card">
          {entries.map((e) => (
            <li key={e.id} className="row">
              <span className="row-main">
                <span className="row-title">{e.label}</span>
                <span className="row-meta">
                  <Badge>{KIND[e.kind] ?? e.kind}</Badge>
                  {e.project && <span>{e.project}{projectInBin(e) && " (in the Bin too)"}</span>}
                  {e.origin && <span>{e.origin}</span>}
                  <span>Deleted by {actorName(e.deletedBy, e.person, "a person")}</span>
                  <RelativeTime iso={e.deletedAt} />
                </span>
              </span>
              <span className="row-end">
                <button type="button" className="btn btn-sm" disabled={busy.has(e.id)} onClick={() => void restore(e)}>Restore</button>
                <ConfirmButton className="btn btn-sm btn-ghost btn-danger" question="Delete for good?" confirmLabel="Delete forever" disabled={busy.has(e.id)}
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
