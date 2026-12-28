import { textWords } from "@/lib/sanitize";
import type { BoardColumn, BoardInfo, CardInfo, CardKind } from "@/lib/store/types";

/*
  The board's data and the PURE operations on it — no React, no fetch — so filtering, ordering
  and "where does a dropped card land" can be reasoned about (and tested) on their own.

  >>> RULE: cards are the only unit of work. There is no second list mirrored onto the board; a
  card says what it is with `kind` ("task" | "bug" | null).
*/

/** A board as `GET /api/boards/{id}?list=1` returns it: every card, without its description. */
export type BoardData = BoardInfo;

/** How many cards a lane draws at first, and how many more each time "Show more" is pressed. */
export const LANE_STEP = 50;

export type KindFilter = "all" | CardKind;

/*
  Filter value for the cards that name no app: what concerns the bench itself, and what nobody filed under an app
  yet. This is how you FIND the second kind and fix it in the card's drawer. It can never collide with a real app: app names are format-checked
  `^[a-z][a-z0-9_]*$` on write, so they cannot start with a bracket.
*/
export const NO_APP = "(none)";

export interface BoardFilter { kind: KindFilter; app: string; query: string }

export const KIND_LABEL: Record<CardKind, string> = { task: "Task", bug: "Bug" };
export const PRIORITY_LABEL: Record<string, string> = { high: "High", medium: "Medium", low: "Low" };

export const inApp = (card: CardInfo, app: string): boolean => !app || (app === NO_APP ? !card.appRef : card.appRef === app);

/**
 * Does the card pass the toolbar's filters? The search matches the title, tags, the app and the
 * ref — so "card12", "#card12", "yoddha" or a word from the title all find it.
 */
export function cardMatches(card: CardInfo, f: BoardFilter): boolean {
  if (f.kind !== "all" && card.kind !== f.kind) return false;
  if (!inApp(card, f.app)) return false;
  const q = f.query.trim().toLowerCase().replace(/^#/, "");
  if (!q) return true;
  return card.title.toLowerCase().includes(q)
    || card.tags.some((t) => t.toLowerCase().includes(q))
    || (card.appRef ?? "").toLowerCase().includes(q)
    || (card.ref ?? "").toLowerCase().includes(q)
    || card.id.toLowerCase().startsWith(q);
}

/** Every card of a lane, in board order. */
export function laneCards(board: BoardData, laneId: string): CardInfo[] {
  return board.cards.filter((c) => c.columnId === laneId).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
}

/** Where a lane stands on the screen, from its left to its right edge. */
export interface LaneBox { id: string; left: number; right: number }

/**
 * The lane at `x`, or the nearest one. Lanes stand side by side, so nothing else is asked.
 *
 * >>> RULE: the lanes and the pointer say which lane it is, never the cards. The nearest corner used to say it, and
 * the cards beside an empty lane are nearer than the corners of that lane: the card was saved there. Exactly between
 * two lanes the card was as far from its own new place as from the nearest card on the other side. It went over, found
 * the same again and went back, until React stopped the page: "This page couldn't load" (#card1371).
 */
export function laneAt(x: number, lanes: readonly LaneBox[]): string | null {
  const gap = (l: LaneBox) => Math.max(l.left - x, x - l.right, 0);
  return lanes.reduce<LaneBox | null>((near, l) => (near && gap(near) <= gap(l) ? near : l), null)?.id ?? null;
}

/** The lane to the left (-1) or to the right (1) of a lane. There is none beside the first and the last. */
export function laneBeside(laneId: string, step: -1 | 1, lanes: readonly LaneBox[]): string | null {
  const row = [...lanes].sort((a, b) => a.left - b.left);
  return row[row.findIndex((l) => l.id === laneId) + step]?.id ?? null;
}

/** Something in a lane as it was measured, from its top to its bottom edge. */
export interface LaneItem { id: string; top: number; bottom: number }

/**
 * The places a lane has for a card of this `height`: the same items, from the top, each with the `top` the card would have
 * there. It begins where the item begins. When it comes from above in the same lane it ends where the item ended,
 * because the ones between move up.
 *
 * >>> RULE: the card gets the place it would lie nearest to. The nearest corner used to say it, and cards are as tall as
 * their titles: a tall one between short ones was always nearest to its own place. No arrow key could move it, and the
 * mouse left it up to two places behind the hand (#card1371, #card1373).
 */
export function placesFor<T extends LaneItem>(cardId: string, height: number, items: readonly T[]): T[] {
  const own = items.find((i) => i.id === cardId);
  return items.map((i) => (own && i.top > own.top ? { ...i, top: i.bottom - height } : i)).sort((a, b) => a.top - b.top);
}

/** What lies under the card in the hand: a card, or a lane that shows none. `below`: the card begins under the middle of that one. */
export interface Under { id: string; laneId: string; below: boolean }

/**
 * How many of the cards a lane shows lie above the card in the hand.
 * In the lane it lies in, it takes the place of the card under it. In another lane it goes before that card, or after
 * it when it hangs below: under the last card, only that says that the end is meant.
 */
export function placeOver(shown: readonly CardInfo[], over: Under, cardId: string): number {
  const at = shown.findIndex((c) => c.id === over.id);
  if (at < 0) return shown.filter((c) => c.id !== cardId).length;
  return at + (over.below && !shown.some((c) => c.id === cardId) ? 1 : 0);
}

/**
 * Where a card with `at` of a lane's VISIBLE cards above it belongs among ALL of the lane's cards: the `toPosition`
 * the API takes (an index that does not count the card itself).
 *
 * >>> WHY this exists: with a filter or a search on, a lane shows a subset, and a place among those says nothing about
 * the hidden ones. The card goes right after the visible card above it, at the top right before the first one.
 */
export function fullIndex(all: CardInfo[], visible: CardInfo[], at: number, movingId: string): number {
  const full = all.filter((c) => c.id !== movingId);
  const shown = visible.filter((c) => c.id !== movingId);
  if (shown.length === 0) return full.length;
  const beside = shown[Math.max(0, Math.min(at, shown.length) - 1)].id;
  return full.findIndex((c) => c.id === beside) + (at > 0 ? 1 : 0);
}

/** A place as a screen reader hears it. `visible` are the cards the lane shows, `at` how many of them lie above this one. */
export const placeText = (visible: readonly CardInfo[], cardId: string, at: number, lane: string): string =>
  `Place ${at + 1} of ${visible.filter((c) => c.id !== cardId).length + 1} in ${lane}.`;

/** A card put into a lane: under `at` of its other cards, or under all of them. */
export interface Move { cardId: string; laneId: string; at: number | "end" }

/**
 * The move that letting go of a card asks for, or null when it was put back in its place. `board` is the board before
 * the drag, `visible` the cards of that lane the person could see, `at` how many of them lie above the card.
 *
 * >>> RULE: "its place" is the one among the VISIBLE cards. Counted among all of them, a card that was picked up and put
 * back with a filter on went behind the hidden cards that follow it (#card1371).
 */
export function dropMove(board: BoardData, visible: CardInfo[], cardId: string, laneId: string, at: number): Move | null {
  if (visible.findIndex((c) => c.id === cardId) === at) return null;
  const all = laneCards(board, laneId), to = fullIndex(all, visible, at, cardId);
  // As a number, the last place makes the server read the whole lane to find it.
  return { cardId, laneId, at: to === all.filter((c) => c.id !== cardId).length ? "end" : to };
}

/** The board after moving one card — what the screen shows while the server catches up. */
export function withCardMoved(board: BoardData, cardId: string, toLaneId: string, toPosition: number | "end"): BoardData {
  const card = board.cards.find((c) => c.id === cardId);
  if (!card) return board;
  const target = laneCards(board, toLaneId).filter((c) => c.id !== cardId);
  target.splice(toPosition === "end" ? target.length : Math.max(0, Math.min(toPosition, target.length)), 0, { ...card, columnId: toLaneId });
  const placed = new Map(target.map((c, i) => [c.id, i]));
  return {
    ...board,
    cards: board.cards.map((c) => (placed.has(c.id) ? { ...c, columnId: toLaneId, position: placed.get(c.id)! } : c)),
  };
}

/** The board with these moves made on it, the oldest first. */
export const withMoves = (board: BoardData, moves: readonly Move[]): BoardData => moves.reduce((b, m) => withCardMoved(b, m.cardId, m.laneId, m.at), board);

/** The lane a card goes back to for rework: where work happens — never UAT, never the last lane. */
export function reworkLane(columns: BoardColumn[]): BoardColumn | null {
  const last = columns.length > 1 ? columns[columns.length - 1] : null;
  return columns.find((c) => /working|progress|doing/i.test(c.title) && c.kind !== "uat" && c.id !== last?.id)
    ?? columns.find((c) => c.kind !== "uat" && c.id !== last?.id)
    ?? columns[0]
    ?? null;
}

/** True when rich text has nothing in it but markup. */
export const isBlank = (html: string): boolean => !textWords(html).trim() && !/<img\b/i.test(html);

/**
 * Who did something, as the UI names them. `person`: the name of somebody else than the reader, or null when nobody knows
 * who it was (lib/whoDidIt.ts). `unknown`: what a page says then, "a person" within a sentence.
 * >>> RULE: `person` is not optional. A page that forgets it would say You for everybody, and now the type check stops it.
 */
export const actorName = (by: string, person: string | null | undefined, unknown = "A person"): string =>
  by === "you" ? (person === undefined ? "You" : person ?? unknown) : /^(ai|claude)$/i.test(by) ? "Claude" : by;
