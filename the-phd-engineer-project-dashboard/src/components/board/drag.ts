import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import {
  closestCorners, PointerSensor,
  type CollisionDetection, type DragEndEvent, type DroppableContainer, type KeyboardCoordinateGetter, type PointerSensorProps,
} from "@dnd-kit/core";
import { hasSortableData, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { laneAt, laneBeside, type LaneBox, type Under } from "./model";

/*
  What dnd-kit asks while a card is in the hand. The rules are in model.ts; this file hands it the measured boxes.

  >>> A lane's body is a drop target, and so is every card in it. A card names its lane as the container it is
  sorted in: Lane.tsx gives `SortableContext` the lane's id.
*/
type Rects = Parameters<CollisionDetection>[0]["droppableRects"];

const laneOf = (d: DroppableContainer): string => String(hasSortableData(d) ? d.data.current.sortable.containerId : d.id);

const laneBoxes = (all: DroppableContainer[], rects: Rects): LaneBox[] => all.flatMap((d) => {
  const box = hasSortableData(d) ? undefined : rects.get(d.id);
  return box ? [{ id: String(d.id), left: box.left, right: box.right }] : [];
});

/** Where a card can be put in a lane: at its cards, or anywhere in it when it holds none. */
function placesIn(laneId: string | null, all: DroppableContainer[]): DroppableContainer[] {
  const inLane = all.filter((d) => laneOf(d) === laneId), cards = inLane.filter((d) => hasSortableData(d));
  return cards.length ? cards : inLane;
}

/**
 * What the card is over: the lane first, then the nearest card in that lane.
 * The pointer names the lane. The arrow keys have none: there the middle of the card itself does.
 */
export const laneThenCard: CollisionDetection = (args) => {
  const { droppableContainers: all, droppableRects, pointerCoordinates, collisionRect } = args;
  const x = pointerCoordinates ? pointerCoordinates.x : collisionRect.left + collisionRect.width / 2;
  return closestCorners({ ...args, droppableContainers: placesIn(laneAt(x, laneBoxes(all, droppableRects)), all) });
};

/**
 * What lies under the card in the hand.
 * >>> WHY not the event's `over`: dnd-kit fills it in after the screen was drawn, so at the drop it is one step old.
 */
export function under({ active, collisions }: Pick<DragEndEvent, "active" | "collisions">): Under | null {
  const target = collisions?.[0]?.data?.droppableContainer as DroppableContainer | undefined;
  if (!target) return null;
  const card = active.rect.current.translated, box = target.rect.current;
  return { id: String(target.id), laneId: laneOf(target), below: !!card && !!box && card.top + card.height / 2 > box.bottom };
}

/**
 * Mouse and pen, not a finger (BoardView says why).
 *
 * >>> WHY it draws the last place before it lets go: dnd-kit drops the card where it last DREW it. A quick hand lets
 * go in the same moment as its last move, and the card was saved where it had been before. A click that slipped by six
 * pixels was over before the card was drawn in the hand. Then dnd-kit reports no end at all, and the board waited for
 * one: no card opened and Refresh asked nothing until the page was loaded again (#card1371).
 */
export class MousePenSensor extends PointerSensor {
  static activators = [{
    eventName: "onPointerDown" as const,
    handler: ({ nativeEvent: e }: ReactPointerEvent) => e.isPrimary && e.button === 0 && e.pointerType !== "touch",
  }];

  constructor(props: PointerSensorProps) {
    let last: { x: number; y: number } | null = null; // none while it may still be a plain click
    const follow = (e: PointerEvent) => { if (last) last = { x: e.clientX, y: e.clientY }; };
    const drawn = (end: () => void) => () => {
      document.removeEventListener("pointerup", follow, true);
      const at = last;
      if (at) flushSync(() => props.onMove(at));
      end();
    };
    document.addEventListener("pointerup", follow, true); // before the library hears it
    super({
      ...props,
      onStart: (at) => { last = at; props.onStart(at); },
      onMove: (at) => { last = at; props.onMove(at); },
      onEnd: drawn(props.onEnd), onCancel: drawn(props.onCancel),
    });
  }
}

/**
 * Where an arrow key takes the card: up and down to the next place in its lane, left and right to the lane beside it.
 * >>> WHY the library is shown one lane only: of the whole board it takes the nearest corner. That skipped an
 * empty lane, and Down on the last card of a lane went on to a lower card of another one (#card1371).
 */
export const byArrow: KeyboardCoordinateGetter = (event, args) => {
  const { droppableContainers, droppableRects } = args.context;
  const all = droppableContainers.getEnabled(), card = droppableContainers.get(args.active);
  if (!card) return undefined;
  const here = laneOf(card), step = event.code === "ArrowLeft" ? -1 : event.code === "ArrowRight" ? 1 : null;
  const places = placesIn(step ? laneBeside(here, step, laneBoxes(all, droppableRects)) : here, all);
  const rects: Rects = new Map(places.flatMap((d) => { const box = droppableRects.get(d.id); return box ? [[d.id, box] as const] : []; }));
  return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableRects: rects } });
};
