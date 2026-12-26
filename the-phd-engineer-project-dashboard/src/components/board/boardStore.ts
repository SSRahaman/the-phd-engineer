import { LIMIT_MS, send, type Reply } from "./api";
import { withMoves, type BoardData, type Move } from "./model";

/*
  One board as this page knows it: the server's newest answer, and on top of it the moves made here that this answer
  cannot know of. React reads it through useBoard.

  >>> RULE: a move is never written into the answer. It was, and the next answer replaced both: of two cards moved
  shortly after each other, the second went back to its old lane for half a second (#card1371).

  >>> WHY this is not inside the hook's file: it outlives the page that shows it (useBoard says why), and which answer
  counts can only be tested without React (test/boardStore.test.ts).
*/

export interface BoardState { board: BoardData; loading: boolean; failed: boolean }
export type BoardStore = ReturnType<typeof boardStore>;

export function boardStore(initial: BoardData) {
  let state: BoardState = { board: initial, loading: false, failed: false };
  let answer = initial;
  let moves: (Move & { saved: boolean })[] = [];
  let asked = 0, held = false, wanted = false, left = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readers = new Set<() => void>();
  const turn = new Map<string, Promise<Reply>>(); // the last move of each card on its way to the server

  function set(change: Partial<BoardState>) {
    state = { ...state, ...change };
    for (const read of readers) read();
  }
  const draw = () => set({ board: withMoves(answer, moves) });

  /**
   * Ask for the board. Only the newest question counts: a slow, older answer never replaces a newer one.
   * >>> RULE: an answer holds the moves that were saved BEFORE it was asked for. Only those are taken off it.
   */
  async function reload(): Promise<void> {
    clearTimeout(timer);
    if (held) { wanted = true; return; }
    const mine = ++asked, known = moves.filter((m) => m.saved);
    set({ loading: true });
    try {
      const res = await fetch(`/api/boards/${initial.id}?list=1`, { cache: "no-store", signal: AbortSignal.timeout(LIMIT_MS) });
      if (!res.ok) throw new Error("Board unavailable");
      const next: BoardData = await res.json();
      if (mine !== asked) return;
      answer = next;
      moves = moves.filter((m) => !known.includes(m));
      set({ failed: false });
      if (!held) draw();
    } catch {
      if (mine === asked) set({ failed: true });
    } finally {
      if (mine === asked) set({ loading: false });
    }
  }

  /** Ask soon: a burst of events (one move publishes two or three) becomes ONE request. A move on its way asks when it is saved. */
  function schedule() {
    clearTimeout(timer);
    if (held) wanted = true;
    else if (moves.every((m) => m.saved)) timer = setTimeout(() => void reload(), 150);
  }

  /**
   * Show a move at once and send it. When it is refused, the card goes back at once, without waiting for an answer that
   * may not come either. The board is asked for after the last move on its way, and only while somebody looks at it.
   * >>> RULE: a card's second move is sent after the answer to its first. Sent side by side, the first can reach the
   * server last, and the card stays in the lane it was taken out of again.
   */
  async function move(m: Move, note?: string): Promise<Reply> {
    clearTimeout(timer);
    const mine = { ...m, saved: false };
    moves = [...moves, mine];
    draw();
    const post = () => send("PATCH", `/api/cards/${m.cardId}`, { toColumnId: m.laneId, toPosition: m.at, note });
    const before = turn.get(m.cardId), sent = before ? before.then(post) : post();
    turn.set(m.cardId, sent);
    const reply = await sent;
    if (turn.get(m.cardId) === sent) turn.delete(m.cardId);
    if (reply.ok) mine.saved = true;
    else { moves = moves.filter((x) => x !== mine); draw(); }
    if (readers.size && moves.every((x) => x.saved)) void reload();
    return reply;
  }

  return {
    state: () => state,
    subscribe(read: () => void) {
      readers.add(read);
      if (left) { left = false; schedule(); } // back on the screen: things may have changed while nobody looked
      return () => {
        readers.delete(read);
        if (!readers.size) { left = true; clearTimeout(timer); }
      };
    },
    reload, schedule, move,
    /** A card is in the hand: the board stands still under it until `release`. */
    hold() { held = true; },
    release() {
      held = false;
      draw(); // an answer that came meanwhile
      if (wanted) { wanted = false; schedule(); }
    },
  };
}
