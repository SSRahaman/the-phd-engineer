"use client";
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Ellipsis } from "lucide-react";
import type { BoardColumn, Card, CardKind } from "@/lib/store/types";
import { MenuButton } from "../ui/Menu";
import { toast } from "../Toaster";
import { AddCard } from "./AddCard";
import { CardTile } from "./CardTile";
import { failure, send } from "./api";

/**
 * One lane: its name and count, its cards (each lane scrolls its own), and "Add card".
 * The whole body is a drop target, so a card can be dropped into an empty lane.
 *
 * >>> A lane can be RENAMED here and nothing else. Adding or deleting lanes is deliberately not
 * offered: "open work" everywhere means "not in the LAST lane" (lib/boardLanes), and the API can
 * only append a lane — so a new one would silently become "done" and re-open nothing.
 */
export function Lane({ lane, lanes, cards, total, filtered, dropTarget, selectedId, defaultKind, app, onOpen, onMove, onChanged }: {
  lane: BoardColumn;
  lanes: BoardColumn[];
  /** The cards to show (already filtered and ordered). */
  cards: Card[];
  /** How many cards the lane holds in all. */
  total: number;
  filtered: boolean;
  /** True while a dragged card is over this lane. */
  dropTarget: boolean;
  selectedId: string | null;
  defaultKind: CardKind | null;
  app: string;
  onOpen: (card: Card) => void;
  onMove: (card: Card, toLaneId: string) => void;
  onChanged: () => void;
}) {
  const { setNodeRef } = useDroppable({ id: lane.id });
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(lane.title);

  async function rename() {
    const title = name.trim();
    setRenaming(false);
    if (!title || title === lane.title) return;
    const reply = await send("PATCH", `/api/columns/${lane.id}`, { title });
    if (!reply.ok) { toast(failure("The lane was not renamed.", reply), "error"); return; }
    onChanged();
  }

  return (
    <section className={`lane${dropTarget ? " is-over" : ""}`} data-lane={lane.id} aria-label={`${lane.title}, ${total} ${total === 1 ? "card" : "cards"}`}>
      <header className="lane-head">
        {renaming ? (
          <input className="input input-sm grow" autoFocus aria-label="Lane name" value={name} maxLength={120}
            onChange={(e) => setName(e.target.value)} onBlur={() => void rename()}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setName(lane.title); setRenaming(false); } }} />
        ) : (
          <>
            <h2 className="lane-title truncate">{lane.title}</h2>
            <span className="meta grow">{filtered && cards.length !== total ? `${cards.length} of ${total}` : total}</span>
            <MenuButton label={`${lane.title} lane options`} className="icon-btn icon-btn-sm"
              items={[{ id: "rename", label: "Rename lane", onSelect: () => { setName(lane.title); setRenaming(true); } }]}>
              <Ellipsis size={16} aria-hidden />
            </MenuButton>
          </>
        )}
      </header>
      <div ref={setNodeRef} className="lane-body">
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          {cards.map((c) => (
            <CardTile key={c.id} card={c} lanes={lanes} selected={c.id === selectedId} onOpen={onOpen} onMove={onMove} />
          ))}
        </SortableContext>
        {cards.length === 0 && <p className="lane-empty">{filtered && total > 0 ? "Nothing matches." : "No cards."}</p>}
      </div>
      <div className="lane-foot">
        <AddCard laneId={lane.id} laneTitle={lane.title} defaultKind={defaultKind} app={app} onAdded={onChanged} />
      </div>
    </section>
  );
}
