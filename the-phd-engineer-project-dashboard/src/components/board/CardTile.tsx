"use client";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowRightLeft } from "lucide-react";
import type { BoardColumn, CardInfo } from "@/lib/store/types";
import { MenuButton } from "../ui/Menu";
import { CardFace } from "./CardFace";

/**
 * One card in a lane. The face is a single button: click (or Enter) opens the card, a mouse drag
 * moves it, Space picks it up for the arrow keys.
 *
 * >>> "Move to…" is a SIBLING of that button, never inside it (a button in a button is invalid
 * and unreachable). It shows on touch widths, where dragging is not offered — a drag there fights
 * the sideways scroll of the lanes and the long-press that selects text.
 */
export function CardTile({ card, lanes, selected, onOpen, onMove }: {
  card: CardInfo;
  lanes: BoardColumn[];
  selected: boolean;
  onOpen: (card: CardInfo) => void;
  onMove: (card: CardInfo, toLaneId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({ id: card.id, transition: null });
  return (
    <div
      ref={setNodeRef}
      className={`card-tile${selected ? " is-selected" : ""}${isDragging ? " is-dragging" : ""}`}
      style={{ transform: CSS.Translate.toString(transform) }}
    >
      <button type="button" className="card-open" {...attributes} {...listeners} onClick={() => onOpen(card)}>
        <CardFace card={card} />
      </button>
      <span className="card-move">
        <MenuButton
          label={`Move “${card.title}” to another lane`} className="icon-btn icon-btn-sm"
          items={lanes.map((l) => ({ id: l.id, label: l.title, checked: l.id === card.columnId, disabled: l.id === card.columnId, onSelect: () => onMove(card, l.id) }))}
        >
          <ArrowRightLeft size={14} aria-hidden />
        </MenuButton>
      </span>
    </div>
  );
}
