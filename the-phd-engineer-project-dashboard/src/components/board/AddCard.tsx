"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import type { CardKind } from "@/lib/store/types";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { failure, send } from "./api";

const KINDS = [{ value: "", label: "No type" }, { value: "task", label: "Task" }, { value: "bug", label: "Bug" }];

/**
 * Add a card to a lane by hand: a title and what it is (task, bug, or neither).
 *
 * >>> A new card inherits what the board is showing: with the Bugs filter on it starts as a bug,
 * and with one app of a bench selected it belongs to that app. Otherwise the card you just added
 * would vanish from the view you added it in.
 * >>> The form stays open after adding — cards are usually written several at a time.
 */
export function AddCard({ laneId, laneTitle, defaultKind, app, onAdded }: {
  laneId: string;
  laneTitle: string;
  defaultKind: CardKind | null;
  app: string;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<string>(defaultKind ?? "");
  const [busy, setBusy] = useState(false);

  const close = () => { setOpen(false); setTitle(""); };
  async function add() {
    const text = title.trim();
    if (!text || busy) return;
    setBusy(true);
    const reply = await send("POST", "/api/cards", { columnId: laneId, title: text, kind: kind || null, app: app || undefined });
    setBusy(false);
    if (!reply.ok) { toast(failure("The card was not added.", reply), "error"); return; }
    setTitle("");
    onAdded();
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-block add-card-open" onClick={() => { setKind(defaultKind ?? ""); setOpen(true); }}>
        <Plus size={14} aria-hidden /> Add card
      </button>
    );
  }
  return (
    <form className="add-card" aria-label={`Add a card to ${laneTitle}`} onSubmit={(e) => { e.preventDefault(); void add(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <input className="input" autoFocus placeholder="Card title" aria-label="Card title" value={title} maxLength={300}
        onChange={(e) => setTitle(e.target.value)} />
      <div className="row">
        <Dropdown value={kind} onChange={setKind} options={KINDS} size="sm" width={104} ariaLabel="Kind" />
        <span className="grow" />
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>Cancel</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !title.trim()}>Add card</button>
      </div>
    </form>
  );
}
