"use client";
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Ellipsis } from "lucide-react";
import type { BoardColumn, CardInfo, CardKind } from "@/lib/store/types";
import { MenuButton } from "../ui/Menu";
import { useFocusBack } from "../ui/useFocusBack";
import { toast } from "../Toaster";
import { AddCard } from "./AddCard";
import { CardTile } from "./CardTile";
import { failure, send } from "./api";
import { LANE_STEP } from "./model";

/**
 * One lane: its name and count, its cards (each lane scrolls its own), and "Add card".
 * The whole body is a drop target, so a card can be dropped into an empty lane.
 *
 * >>> A lane can be RENAMED here and nothing else. Adding or deleting lanes is deliberately not
 * offered: "open work" everywhere means "not in the LAST lane" (lib/boardLanes), and the API can
 * only append a lane — so a new one would silently become "done" and re-open nothing.
 */
export function Lane({ lane, lanes, cards, matching, total, filtered, dropTarget, selectedId, defaultKind, app, apps, onOpen, onMove, onChanged, onMore }: {
  lane: BoardColumn;
  lanes: BoardColumn[];
  /** The cards to draw (already filtered, ordered and cut to the first ones). */
  cards: CardInfo[];
  /** How many cards pass the filter, drawn or not. */
  matching: number;
  /** How many cards the lane holds in all. */
  total: number;
  filtered: boolean;
  /** True while a dragged card is over this lane. */
  dropTarget: boolean;
  selectedId: string | null;
  defaultKind: CardKind | null;
  app: string;
  apps: string[];
  onOpen: (card: CardInfo) => void;
  onMove: (card: CardInfo, toLaneId: string) => void;
  onChanged: () => void;
  /** Draw more of the lane, or all of it. */
  onMore: (all?: boolean) => void;
}) {
  const { setNodeRef } = useDroppable({ id: lane.id });
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(lane.title);
  const [busy, setBusy] = useState(false);
  const [field, options, closing] = useFocusBack<HTMLInputElement>();

  /** The menu that opened the field has the keyboard again. >>> WHY only from the field: leaving it saves too, and whoever has gone on is not called back (#card1795). */
  const close = () => { if (document.activeElement === field.current) closing(); setRenaming(false); };
  /** Enter and leaving the field both save. >>> RULE: the field stays with the name until the server has it (#card1796). */
  async function rename() {
    const title = name.trim();
    if (busy) return;
    if (!title || title === lane.title) { close(); return; }
    setBusy(true);
    const reply = await send("PATCH", `/api/columns/${lane.id}`, { title });
    setBusy(false);
    if (!reply.ok) { toast(failure("The lane was not renamed.", reply), "error"); return; }
    close();
    onChanged();
  }

  // The button moves down with the new cards, or goes away. A keyboard carries on at the first new one.
  function more(button: HTMLElement) {
    const list = button.parentElement, first = cards.length;
    onMore();
    requestAnimationFrame(() => list?.querySelectorAll<HTMLElement>(".card-open")[first]?.focus());
  }

  return (
    <section className={`lane${dropTarget ? " is-over" : ""}`} data-lane={lane.id} aria-label={`${lane.title}, ${total} ${total === 1 ? "card" : "cards"}`}>
      <header className="lane-head">
        {renaming ? (
          <input ref={field} className="input input-sm grow" autoFocus aria-label="Lane name" value={name} maxLength={120} readOnly={busy}
            onChange={(e) => setName(e.target.value)} onBlur={() => void rename()}
            // >>> WHY preventDefault: the button has the keyboard before the key is up, and the same press of Enter would open its menu.
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void rename(); } if (e.key === "Escape") { e.stopPropagation(); setName(lane.title); close(); } }} />
        ) : (
          <>
            <h2 className="lane-title truncate">{lane.title}</h2>
            <span className="meta grow">{filtered && matching !== total ? `${matching} of ${total}` : total}</span>
            <MenuButton ref={options} label={`${lane.title} lane options`} className="icon-btn icon-btn-sm"
              items={[{ id: "rename", label: "Rename lane", onSelect: () => { setName(lane.title); setRenaming(true); } }]}>
              <Ellipsis size={16} aria-hidden />
            </MenuButton>
          </>
        )}
      </header>
      <div ref={setNodeRef} className="lane-body">
        {/* >>> RULE: the id is the lane's. While a card is carried, it says which lane a card belongs to (drag.ts). */}
        <SortableContext id={lane.id} items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          {cards.map((c) => (
            <CardTile key={c.id} card={c} lanes={lanes} selected={c.id === selectedId} onOpen={onOpen} onMove={onMove} />
          ))}
        </SortableContext>
        {matching > cards.length && <button type="button" className="btn btn-sm" onClick={(e) => more(e.currentTarget)}>Show {Math.min(LANE_STEP, matching - cards.length)} more</button>}
        {cards.length === 0 && <p className="lane-empty">{filtered && total > 0 ? "Nothing matches." : "No cards."}</p>}
      </div>
      <div className="lane-foot">
        <AddCard laneId={lane.id} laneTitle={lane.title} defaultKind={defaultKind} app={app} apps={apps} onAdded={() => { onMore(true); onChanged(); }} />
      </div>
    </section>
  );
}
