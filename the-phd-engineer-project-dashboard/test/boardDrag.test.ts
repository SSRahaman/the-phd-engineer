import { test } from "node:test";
import assert from "node:assert/strict";
import { closestCorners, KeyboardSensor, type CollisionDetection, type DroppableContainer, type KeyboardCoordinateGetter, type KeyboardSensorProps, type PointerSensorProps } from "@dnd-kit/core";
import { byArrow, laneThenCard, MousePenSensor, under } from "../src/components/board/drag";
import { laneAt, placeOver } from "../src/components/board/model";
import type { CardInfo } from "../src/lib/store/types";

/*
  Which lane and which card lie under the card in the hand, and where an arrow key takes it (#card1371).

  >>> The board is replayed as dnd-kit measures it in a window of 1440 by 813: five lanes side by side, each with its
  cards. A card that comes over another lane is put into that lane at once, as BoardView does, and everything is
  measured again. `closestCorners`, which used to decide, is replayed too: it shows that the replay finds the faults.
  >>> A card that was put into another lane is the LAST target dnd-kit knows, and of two targets that are equally far the
  first one wins. Exactly between two lanes that made the card go to and fro without an end.
*/
const WIDTH = 217, STEP = 231, TOP = 212, HEIGHT = 536, CARD = 64, GAP = 8;
const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
type Box = ReturnType<typeof box>;
type Lanes = string[][];

const laneBox = (i: number) => box(265 + i * STEP, TOP, WIDTH, HEIGHT);
/** A card is as tall as its title. "T" has a long one, all others have one line. */
const heightOf = (id: string) => (id === "T" ? 211 : CARD);
const cardBox = (lanes: Lanes, i: number, place: number) =>
  box(265 + i * STEP + 8, lanes[i].slice(0, place).reduce((y, id) => y + heightOf(id) + GAP, TOP + 2), WIDTH - 16, heightOf(lanes[i][place]));
const counts = (...n: number[]): Lanes => n.map((many, i) => Array.from({ length: many }, (_, k) => "ABCDE"[i] + k));

/** As much of an element as dnd-kit asks for when it looks for what scrolls. */
const node = { nodeType: 1, ownerDocument: { defaultView: { Document: class {}, HTMLElement: class {}, SVGElement: class {} } } };

/** The drop targets of the page: each lane's body, and its cards. The one named `moved` was added last. */
function targets(lanes: Lanes, moved = ""): DroppableContainer[] {
  const spot = (id: string, rect: Box, data: object) => ({ id, key: id, disabled: false, node: { current: node }, rect: { current: rect }, data: { current: data } }) as unknown as DroppableContainer;
  return lanes.flatMap((cards, i) => [
    spot("lane" + i, laneBox(i), {}),
    ...cards.map((id, index) => spot(id, cardBox(lanes, i, index), { sortable: { containerId: "lane" + i, items: cards, index } })),
  ]).sort((a, b) => Number(a.id === moved) - Number(b.id === moved));
}
const laneOf = (lanes: Lanes, id: string) => (id.startsWith("lane") ? Number(id.slice(4)) : lanes.findIndex((l) => l.includes(id)));

/** Carry `card` to the pointer and let the page settle. How often did it change its lane, and what is under it at the end? */
function carry(find: CollisionDetection, start: Lanes, card: string, pointer: { x: number; y: number } | null, held: Box) {
  let lanes = start;
  for (let moves = 0; moves < 50; moves++) {
    const all = targets(lanes, moves ? card : "");
    const over = find({
      active: { id: card } as never, collisionRect: held, droppableContainers: all, pointerCoordinates: pointer,
      droppableRects: new Map(all.map((d) => [d.id, d.rect.current!])),
    })[0]?.id as string;
    const to = laneOf(lanes, over);
    if (to === laneOf(lanes, card)) return { moves, lane: to, over };
    const others = lanes.map((l) => l.filter((id) => id !== card)), at = others[to].indexOf(over);
    lanes = others.map((l, i) => (i === to ? l.toSpliced(at < 0 ? l.length : at, 0, card) : l));
  }
  return { moves: Infinity, lane: -1, over: "" };
}
/** The card's own box when it was taken by its middle and the pointer is at x, y. */
const inHand = (x: number, y: number, height = CARD) => box(x - (WIDTH - 16) / 2, y - height / 2, WIDTH - 16, height);
const drop = (find: CollisionDetection, lanes: Lanes, card: string, x: number, y: number) => carry(find, lanes, card, { x, y }, inHand(x, y, heightOf(card)));
const middle = (lane: number) => laneBox(lane).left + WIDTH / 2;

test("the replay shows both faults of the old way: the lane beside an empty one, and no end", () => {
  assert.equal(drop(closestCorners, counts(4, 0, 0, 3, 10), "A0", middle(2), TOP + HEIGHT * 0.3).lane, 3, "let go over Testing, saved in UAT");
  assert.equal(drop(closestCorners, counts(7, 1, 0, 30, 60), "A0", middle(2), TOP + 30).moves, Infinity, "to and fro over an empty lane, until React stops the page");
  assert.equal(drop(closestCorners, counts(3, 40, 40), "A0", (middle(1) + middle(2)) / 2, TOP + 250).moves, Infinity, "and between two full ones");
});

test("a card is in the lane its pointer is over, empty or full, near the top or far down", () => {
  for (const lanes of [counts(5, 0, 0, 0, 0), counts(4, 0, 0, 3, 10), counts(7, 1, 0, 30, 60), counts(16, 0, 0, 120, 46)])
    for (let to = 0; to < 5; to++)
      for (const y of [2, 20, 30, 100, 268, 400, 530]) {
        const end = drop(laneThenCard, lanes, "A1", middle(to), TOP + y);
        assert.equal(end.lane, to, `${lanes.map((l) => l.length)}: over lane ${to}, ${y} px below its top`);
        assert.ok(end.moves <= 1, "the card goes there once and stays");
      }
});

test("whatever lane the card lies in, the pointer names the same one: nothing can go back and forth", () => {
  for (let x = 200; x < 1440; x += 7) for (const y of [215, 240, 300, 700]) {
    const found = [0, 1, 2, 3, 4].map((at) => {
      const lanes = counts(7, 1, 0, 30, 60).map((l) => l.filter((id) => id !== "A0")).map((l, i) => (i === at ? ["A0", ...l] : l));
      const all = targets(lanes, "A0");
      return laneOf(lanes, String(laneThenCard({
        active: { id: "A0" } as never, collisionRect: inHand(x, y), droppableContainers: all, pointerCoordinates: { x, y }, droppableRects: new Map(all.map((d) => [d.id, d.rect.current!])),
      })[0].id));
    });
    assert.equal(new Set(found).size, 1, `at ${x}, ${y}: ${found}`);
  }
});

test("in a lane with cards the nearest card counts, in an empty one the lane itself", () => {
  const lanes = counts(3, 0, 5);
  assert.equal(drop(laneThenCard, lanes, "A0", middle(2), TOP + 2 + 3 * (CARD + GAP) + CARD / 2).over, "A0", "it took the place of C3");
  assert.equal(laneThenCard({ active: { id: "A0" } as never, collisionRect: inHand(middle(1), 400), droppableContainers: targets(lanes), pointerCoordinates: { x: middle(1), y: 400 }, droppableRects: new Map(targets(lanes).map((d) => [d.id, d.rect.current!])) })[0].id, "lane1");
});

test("beside the lanes, or between two, the nearest lane counts", () => {
  const lanes = [0, 1, 2].map((i) => ({ id: "lane" + i, left: laneBox(i).left, right: laneBox(i).right }));
  assert.equal(laneAt(0, lanes), "lane0");
  assert.equal(laneAt(5000, lanes), "lane2");
  assert.equal(laneAt(laneBox(0).right + 3, lanes), "lane0");
  assert.equal(laneAt(laneBox(1).left - 3, lanes), "lane1");
  assert.equal(laneAt(10, []), null, "before the lanes are measured there is none");
});

/** Press arrow keys on `card`, one after the other. Each time the page moves the card as `carry` does. */
function press(lanes: Lanes, card: string, ...keys: string[]): string {
  let held = cardBox(lanes, laneOf(lanes, card), lanes[laneOf(lanes, card)].indexOf(card)), over = card;
  for (const code of keys) {
    const all = targets(lanes), byId = new Map(all.map((d) => [d.id, d])), rects = new Map(all.map((d) => [d.id, d.rect.current!]));
    const to = byArrow({ code, preventDefault() {} } as KeyboardEvent, {
      active: card, currentCoordinates: { x: held.left, y: held.top },
      context: { active: byId.get(card), collisionRect: held, droppableRects: rects, over: byId.get(over), scrollableAncestors: [], droppableContainers: { getEnabled: () => all, get: (id: string) => byId.get(id) } },
    } as unknown as Parameters<KeyboardCoordinateGetter>[1]);
    if (!to) continue;
    held = box(to.x, to.y, WIDTH - 16, heightOf(card));
    const find = (now: Lanes) => { const t = targets(now); return String(laneThenCard({ active: { id: card } as never, collisionRect: held, droppableContainers: t, pointerCoordinates: null, droppableRects: new Map(t.map((d) => [d.id, d.rect.current!])) })[0].id); };
    over = find(lanes);
    const lane = laneOf(lanes, over);
    if (lane === laneOf(lanes, card)) continue;
    const others = lanes.map((l) => l.filter((id) => id !== card)), at = others[lane].indexOf(over);
    lanes = others.map((l, i) => (i === lane ? l.toSpliced(at < 0 ? l.length : at, 0, card) : l));
    over = find(lanes);
  }
  const lane = laneOf(lanes, over);
  return `${lane} ${over.startsWith("lane") ? 0 : lanes[lane].indexOf(over)}`;
}

test("the arrow keys go one place or one lane, also into an empty lane, and Down stops at the end of the lane", () => {
  const lanes = counts(6, 0, 0, 8, 3);
  assert.equal(press(lanes, "A1", "ArrowDown", "ArrowDown", "ArrowDown"), "0 4");
  assert.equal(press(lanes, "A3", "ArrowUp"), "0 2");
  assert.equal(press(lanes, "A5", "ArrowDown", "ArrowDown"), "0 5", "not on to a card of UAT that lies lower");
  assert.equal(press(lanes, "A0", "ArrowUp"), "0 0");
  assert.equal(press(lanes, "A0", "ArrowRight"), "1 0", "an empty lane is not skipped");
  assert.equal(press(lanes, "A0", "ArrowRight", "ArrowRight", "ArrowRight"), "3 0");
  assert.equal(press(lanes, "D6", "ArrowLeft", "ArrowLeft"), "1 0");
  assert.equal(press(lanes, "D2", "ArrowRight", "ArrowDown"), "4 3");
  assert.equal(press(lanes, "E1", "ArrowRight"), "4 1", "there is no lane after the last one");
});

test("a card much taller than the others goes one place with each key, and so does a short one past it", () => {
  const lanes = [["A0", "T", "A1", "A2", "A3"], ["B0", "B1", "B2"]];
  assert.equal(press(lanes, "T", "ArrowDown"), "0 2", "its corners were nearest to its own place wherever it went: no key could move it");
  assert.equal(press(lanes, "T", "ArrowDown", "ArrowDown", "ArrowDown"), "0 4");
  assert.equal(press(lanes, "T", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "ArrowUp"), "0 0");
  assert.equal(press(lanes, "A0", "ArrowDown"), "0 1", "not past two cards at once");
  assert.equal(press(lanes, "A0", "ArrowDown", "ArrowDown", "ArrowUp"), "0 1");
  assert.equal(press(lanes, "A3", "ArrowUp", "ArrowUp", "ArrowUp"), "0 1");
  assert.equal(press(lanes, "A3", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"), "0 3", "and back");
  assert.equal(press(lanes, "T", "ArrowRight", "ArrowDown"), "1 2");
});

test("with the mouse a card lies in the place nearest to where it is held, whatever its height", () => {
  const lanes = [["T", "A1", "A2", "A3", "A4", "A5"], []];
  for (let place = 0; place < 6; place++) for (const off of [-30, 0, 30]) {
    const y = TOP + 2 + place * (CARD + GAP) + off;
    assert.equal(drop(laneThenCard, lanes, "T", middle(0), y + heightOf("T") / 2).over, lanes[0][place], `held ${off} px from place ${place + 1}. It stayed up to two places behind the hand`);
  }
});

test("a card from another lane goes before the card it begins at, and after the last one when it is held lower", () => {
  /** The place `card` gets in the second lane when it is held with its top at `y`, before that lane has made room. */
  const place = (cards: string[], card: string, y: number) => {
    const all = targets([[card], cards]), held = inHand(middle(1), y + heightOf(card) / 2, heightOf(card));
    const collisions = laneThenCard({
      active: { id: card } as never, collisionRect: held, droppableContainers: all, pointerCoordinates: { x: middle(1), y }, droppableRects: new Map(all.map((d) => [d.id, d.rect.current!])),
    });
    const over = under({ active: { id: card, rect: { current: { initial: held, translated: held } } } as never, collisions })!;
    return [over.laneId, placeOver(cards.map((id) => ({ id }) as CardInfo), over, card)].join(" ");
  };
  const top = (cards: string[], i: number) => cardBox([[], cards], 1, i).top;
  for (const [card, cards] of [["A0", ["B0", "B1", "B2"]], ["A0", ["B0", "T", "B2"]], ["T", ["B0", "B1", "B2"]]] as const) {
    for (let i = 0; i < 3; i++) assert.equal(place([...cards], card, top([...cards], i) + 5), "lane1 " + i, `${card} held at ${cards[i]}`);
    assert.equal(place([...cards], card, top([...cards], 2) + CARD), "lane1 3", `${card} held below the last card`);
  }
  assert.equal(place([], "T", TOP + 300), "lane1 0");
});

/** What the board hears of a press at 100, 100, or of a card picked up with a key, and what follows it. The page is two plain event targets. */
async function hears(how: "mouse" | "keys", ...events: [type: string, x: number, y: number][]): Promise<string[]> {
  const document = Object.assign(new EventTarget(), { getSelection: () => null }), window = Object.assign(new EventTarget(), { KeyboardEvent: Event }), heard: string[] = [];
  Object.assign(globalThis, { document, window });
  const say = (what: string) => (at?: unknown) => {
    const place = at as { x: number; y: number } | undefined;
    heard.push(place?.x === undefined ? what : `${what} ${place.x},${place.y}`);
  };
  const board = { active: "A0", activeNode: { node: { current: null } }, onStart: say("picked up"), onMove: say("at"), onEnd: say("let go"), onCancel: say("cancelled"), onAbort() {}, onPending() {} };
  try {
    if (how === "keys") new KeyboardSensor({ ...board, options: {}, event: new Event("keydown") } as unknown as KeyboardSensorProps);
    else new MousePenSensor({ ...board, options: { activationConstraint: { distance: 6 } }, event: Object.assign(new Event("pointerdown"), { clientX: 100, clientY: 100 }) } as unknown as PointerSensorProps);
    await new Promise((r) => { setTimeout(r); }); // the arrow keys are listened to a moment later
    for (const [type, clientX, clientY] of events) (type === "resize" ? window : document).dispatchEvent(Object.assign(new Event(type), { clientX, clientY, code: "Escape" }));
  } finally { Reflect.deleteProperty(globalThis, "document"); Reflect.deleteProperty(globalThis, "window"); }
  return heard;
}

test("a card is dropped where the button was let go, also when the hand was quicker than the screen", async () => {
  assert.deepEqual(await hears("mouse", ["pointermove", 110, 100], ["pointermove", 300, 200], ["pointerup", 320, 210]), ["picked up 100,100", "at 300,200", "at 320,210", "let go"]);
  assert.deepEqual(await hears("mouse", ["pointermove", 400, 100], ["pointerup", 400, 100]), ["picked up 100,100", "at 400,100", "let go"], "one single move");
  assert.deepEqual(await hears("mouse", ["pointermove", 110, 100], ["pointermove", 300, 200], ["keydown", 0, 0]), ["picked up 100,100", "at 300,200", "at 300,200", "cancelled"], "Escape in the same moment");
  assert.deepEqual(await hears("mouse", ["pointerup", 100, 100]), ["let go"], "a plain click has no place");
});

test("a window that changes its size ends the drag: it is how the board tells dnd-kit that its page was left", async () => {
  assert.deepEqual(await hears("mouse", ["pointermove", 110, 100], ["pointermove", 300, 200], ["resize", 0, 0], ["pointerup", 300, 200]), ["picked up 100,100", "at 300,200", "at 300,200", "cancelled"], "letting go afterwards moves nothing");
  assert.deepEqual(await hears("keys", ["keydown", 0, 0], ["resize", 0, 0]), ["picked up 0,0", "cancelled"], "a key is heard while the card is in the hand");
  assert.deepEqual(await hears("keys", ["resize", 0, 0], ["keydown", 0, 0]), ["picked up 0,0", "cancelled"], "and is only a key afterwards");
});
