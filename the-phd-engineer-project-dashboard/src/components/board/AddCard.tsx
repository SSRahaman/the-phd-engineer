"use client";
import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import type { CardKind } from "@/lib/store/types";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { Unsaved } from "../Unsaved";
import { useDraft } from "../useDraft";
import { failure, send } from "./api";

const KINDS = [{ value: "", label: "No type" }, { value: "task", label: "Task" }, { value: "bug", label: "Bug" }];

/**
 * Add a card to a lane by hand: a title and what it is (task, bug, or neither).
 *
 * >>> A new card inherits what the board is showing: with the Bugs filter on it starts as a bug,
 * and with one app of a bench selected it belongs to that app. Otherwise the card you just added
 * would vanish from the view you added it in.
 * >>> The form stays open after adding — cards are usually written several at a time.
 * >>> RULE: a title that was not added yet stays (#card1372). After a reload the form is open with it. Escape
 * puts the form away and keeps the title, Cancel throws it away.
 */
export function AddCard({ laneId, laneTitle, defaultKind, app, onAdded }: {
  laneId: string;
  laneTitle: string;
  defaultKind: CardKind | null;
  app: string;
  onAdded: () => void;
}) {
  const words = useDraft<{ title: string; kind: string }>(`lane/${laneId}/new`);
  const [open, setOpen] = useState<boolean | null>(null);    // null: nobody decided yet, so unsaved words open it
  const [chosen, setChosen] = useState<string>(defaultKind ?? "");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const title = words.now?.title ?? "", kind = words.now?.kind ?? chosen;

  function type(next: string) { setOpen(true); setChosen(kind); words.set(next ? { title: next, kind } : null); }
  function choose(next: string) { setChosen(next); if (words.now) words.set({ ...words.now, kind: next }); }
  function cancel() { words.set(null); setOpen(false); }
  async function add() {
    const sent = words.read(), input = field.current;
    if (!sent?.title.trim() || busy) return;
    setOpen(true); setBusy(true);
    // Marked, so that the next title is typed over this one while it is on its way.
    input?.focus(); input?.select();
    const reply = await send("POST", "/api/cards", { columnId: laneId, title: sent.title.trim(), kind: sent.kind || null, app: app || undefined });
    setBusy(false);
    if (reply.ok) { words.saved(sent, (since) => (since.title === sent.title ? null : since)); onAdded(); return; }
    toast(failure("The card was not added.", reply), "error");
    // Typed over since: the refused title comes back in front, so neither is lost.
    const since = words.read();
    if (since && !since.title.startsWith(sent.title)) words.set({ ...since, title: `${sent.title} ${since.title}` });
    else if (input && document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    words.wait();
  }

  if (!(open ?? !!words.now)) {
    return (
      <button type="button" className="btn btn-ghost btn-block add-card-open" onClick={() => { setChosen(defaultKind ?? ""); setOpen(true); }}>
        <Plus size={14} aria-hidden /> Add card
      </button>
    );
  }
  return (
    <form className="add-card" aria-label={`Add a card to ${laneTitle}`} onSubmit={(e) => { e.preventDefault(); void add(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); words.wait(); setOpen(false); } }}>
      <input ref={field} className="input" autoFocus={!!open} placeholder="Card title" aria-label="Card title" value={title} maxLength={300}
        onChange={(e) => type(e.target.value)} />
      <Unsaved waiting={words.waiting} kept={words.kept} />
      {/* The buttons go under the kind where the lane is narrow. In one line "Add card" was cut off there. */}
      <div className="cluster">
        <Dropdown value={kind} onChange={choose} options={KINDS} size="sm" width={104} ariaLabel="Kind" />
        <span className="cluster push-end">
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>{words.waiting ? "Discard" : "Cancel"}</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !title.trim()}>Add card</button>
        </span>
      </div>
    </form>
  );
}
