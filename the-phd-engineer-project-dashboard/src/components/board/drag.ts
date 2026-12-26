import { closestCorners, type CollisionDetection, type DroppableContainer, type KeyboardCoordinateGetter } from "@dnd-kit/core";
import { hasSortableData, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { laneAt, laneBeside, type LaneBox } from "./model";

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
