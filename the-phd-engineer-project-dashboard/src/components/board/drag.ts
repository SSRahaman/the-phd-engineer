import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import {
  PointerSensor,
  type CollisionDetection, type DragEndEvent, type DroppableContainer, type KeyboardCoordinateGetter, type PointerSensorProps, type UniqueIdentifier,
} from "@dnd-kit/core";
import { hasSortableData } from "@dnd-kit/sortable";
import { laneAt, laneBeside, placesFor, type LaneBox, type Under } from "./model";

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

/** The places a lane has for the card in the hand, from the top: at its cards, or anywhere in it when it holds none. */
function placesIn(laneId: string | null, all: DroppableContainer[], rects: Rects, cardId: UniqueIdentifier, height: number) {
  const inLane = all.filter((d) => laneOf(d) === laneId), cards = inLane.filter((d) => hasSortableData(d));
  return placesFor(String(cardId), height, (cards.length ? cards : inLane).flatMap((target) => {
    const box = rects.get(target.id);
    return box ? [{ id: String(target.id), target, left: box.left, top: box.top, bottom: box.bottom }] : [];
  }));
}
const nearestTo = (top: number) => (a: { top: number }, b: { top: number }) => Math.abs(a.top - top) - Math.abs(b.top - top);

/**
 * What the card is over: the lane first, then the place in it that is nearest.
 * The pointer names the lane. The arrow keys have none: there the middle of the card itself does.
 */
export const laneThenCard: CollisionDetection = ({ active, droppableContainers: all, droppableRects: rects, pointerCoordinates, collisionRect: held }) => {
  const x = pointerCoordinates ? pointerCoordinates.x : held.left + held.width / 2;
  return placesIn(laneAt(x, laneBoxes(all, rects)), all, rects, active.id, held.height)
    .sort(nearestTo(held.top)).map(({ id, target }) => ({ id, data: { droppableContainer: target } }));
};

/**
 * What lies under the card in the hand.
 * >>> WHY not the event's `over`: dnd-kit fills it in after the screen was drawn, so at the drop it is one step old.
 */
export function under({ active, collisions }: Pick<DragEndEvent, "active" | "collisions">): Under | null {
  const target = collisions?.[0]?.data?.droppableContainer as DroppableContainer | undefined;
  if (!target) return null;
  const card = active.rect.current.translated, box = target.rect.current;
  return { id: String(target.id), laneId: laneOf(target), below: !!card && !!box && card.top > (box.top + box.bottom) / 2 };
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

const STEP: Record<string, -1 | 1> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 };

/**
 * Where an arrow key takes the card: up and down to the next place in its lane, left and right to the lane beside it.
 * >>> WHY not the library's own way: of the whole board it takes the nearest corner. That skipped an empty lane, and
 * Down on the last card of a lane went on to a lower card of another one (#card1371).
 */
export const byArrow: KeyboardCoordinateGetter = (event, { active, context }) => {
  const { droppableContainers, droppableRects: rects, collisionRect: held } = context;
  const step = STEP[event.code], card = droppableContainers.get(active), all = droppableContainers.getEnabled();
  if (!step || !card || !held) return undefined;
  event.preventDefault(); // the page would scroll as well
  const here = laneOf(card), aside = event.code === "ArrowLeft" || event.code === "ArrowRight";
  const places = placesIn(aside ? laneBeside(here, step, laneBoxes(all, rects)) : here, all, rects, active, held.height);
  const [near] = [...places].sort(nearestTo(held.top));
  const to = aside ? near : places[places.indexOf(near) + step];
  return to && { x: to.left, y: to.top };
};
