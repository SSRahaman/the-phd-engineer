"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import type { CardKind } from "@/lib/store/types";
import { appOptions } from "../AppScope";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { useFocusBack } from "../ui/useFocusBack";
import { Unsaved } from "../Unsaved";
import { addWords, useDraft } from "../useDraft";
import { failure, send } from "./api";

const KINDS = [{ value: "", label: "No type" }, { value: "task", label: "Task" }, { value: "bug", label: "Bug" }];

/** `app` is "" for the bench itself. Words that a release before #card1658 kept have none. */
interface NewCard { text: string; kind: string; app?: string }

/**
 * Add a card to a lane by hand: a title, what it is (task, bug, or neither) and, on a bench, the app it is for.
 *
 * >>> A new card inherits what the board is showing: with the Bugs filter on it starts as a bug,
 * and with one app of a bench selected it belongs to that app. Otherwise the card you just added
 * would vanish from the view you added it in.
 * >>> WHY the app has a menu (#card1658): with all apps on the board the card belonged to none of them, and nothing said so.
 * No session in an app ever heard of it.
 * >>> The form stays open after adding — cards are usually written several at a time.
 * >>> RULE: a title that was not added yet stays (#card1372). After a reload the form is open with it. Escape
 * puts the form away and keeps the title, Cancel throws it away.
 */
export function AddCard({ laneId, laneTitle, defaultKind, app, apps, onAdded }: {
  laneId: string;
  laneTitle: string;
  defaultKind: CardKind | null;
  /** The app that the board shows. "" while it shows all of them, or the bench itself. */
  app: string;
  /** The apps of the bench. A project that is no bench has none, and no menu for them. */
  apps: string[];
  onAdded: () => void;
}) {
  const words = useDraft<NewCard>(`lane/${laneId}/new`);
  const [open, setOpen] = useState<boolean | null>(null);    // null: nobody decided yet, so unsaved words open it
  const [chosen, setChosen] = useState<string>(defaultKind ?? "");
  // What the menu showed while somebody typed or chose. It holds until the board shows another app.
  const [picked, setPicked] = useState<{ app: string; shown: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, openButton, closing] = useFocusBack<HTMLFormElement>();
  const title = words.now?.text ?? "", kind = words.now?.kind ?? chosen;
  const forApp = words.now?.app ?? (picked?.shown === app ? picked.app : app);

  function type(text: string) { setOpen(true); setChosen(kind); setPicked({ app: forApp, shown: app }); words.set(text ? { text, kind, app: forApp } : null); }
  function choose(next: string) { setChosen(next); if (words.now) words.set({ ...words.now, kind: next }); }
  function chooseApp(next: string) { setPicked({ app: next, shown: app }); if (words.now) words.set({ ...words.now, app: next }); }
  function cancel() { closing(); words.set(null); setOpen(false); }
  async function add() {
    if (busy) return;
    setOpen(true);
    await addWords(words, form.current, async (sent) => {
      setBusy(true);
      const reply = await send("POST", "/api/cards", { columnId: laneId, title: sent.text.trim(), kind: sent.kind || null, app: (sent.app ?? forApp) || undefined });
      setBusy(false);
      if (reply.ok) onAdded(); else toast(failure("The card was not added.", reply), "error");
      return reply.ok;
    });
  }

  if (!(open ?? !!words.now)) {
    return (
      <button ref={openButton} type="button" className="btn btn-ghost btn-block add-card-open" onClick={() => { setChosen(defaultKind ?? ""); setPicked(null); setOpen(true); }}>
        <Plus size={14} aria-hidden /> Add card
      </button>
    );
  }
  return (
    <form ref={form} className="add-card" aria-label={`Add a card to ${laneTitle}`} onSubmit={(e) => { e.preventDefault(); void add(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closing(); words.wait(); setOpen(false); } }}>
      <input className="input" autoFocus={!!open} placeholder="Card title" aria-label="Card title" value={title} maxLength={300}
        onChange={(e) => type(e.target.value)} />
      <Unsaved waiting={words.waiting} kept={words.kept} />
      {/* The buttons go under the kind where the lane is narrow. In one line "Add card" was cut off there. */}
      <div className={`cluster${apps.length ? " add-card-bench" : ""}`}>
        <Dropdown value={kind} onChange={choose} options={KINDS} size="sm" width={104} ariaLabel="Kind" />
        {/* An app that is not in the list yet stays in the menu: the list comes a moment after the words. */}
        {apps.length > 0 && <Dropdown value={forApp} onChange={chooseApp} options={appOptions(!forApp || apps.includes(forApp) ? apps : [...apps, forApp])} size="sm" width={140} ariaLabel="App" />}
        <span className="cluster push-end">
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>{words.waiting ? "Discard" : "Cancel"}</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !title.trim()}>Add card</button>
        </span>
      </div>
    </form>
  );
}
