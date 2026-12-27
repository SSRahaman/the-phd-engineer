import { LIMIT_MS, send, type Reply } from "./api";
import { withMoves, type BoardData, type Move } from "./model";

/*
  One board as this page knows it: the server's newest answer, and on top of it the moves made here that this answer
  cannot know of. React reads it through useBoard.

  >>> RULE: a move is never written into the answer. It was, and the next answer replaced both: of two cards moved
  shortly after each other, the second went back to its old lane for half a second (#card1371).

  >>> WHY this is not inside the hook's file: it outlives the page that shows it (`boardOf` says why), and which answer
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
  let before: Promise<Reply> | undefined; // the last move on its way to the server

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
   * >>> RULE: a move is sent after the answer to the one before it. The server counts the place in the lane as it finds
   * it: sent side by side, a card put under another one came to lie one place too low, and of two moves of one card the
   * first could win. A page that is closed sends what still waits at once, because a move that is lost is worse.
   */
  async function move(m: Move, note?: string): Promise<Reply> {
    clearTimeout(timer);
    const mine = { ...m, saved: false };
    moves = [...moves, mine];
    draw();
    let going: Promise<Reply> | undefined;
    const go = () => (going ??= send("PATCH", `/api/cards/${m.cardId}`, { toColumnId: m.laneId, toPosition: m.at, note }));
    const sent = before ? before.then(go) : go();
    before = sent;
    window.addEventListener("pagehide", go);
    const reply = await sent;
    window.removeEventListener("pagehide", go);
    if (before === sent) before = undefined;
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

/*
  >>> WHY a board outlives its page: on the browser's Back, Next shows the answer of the first visit once more, however
  much has changed since. Cards moved on that visit stood in their old lanes again (#card1371). `initial` is then the
  very same object, and by it the board of that visit is found: with the moves, and it asks once for what is new.
  A page opened by a link comes with a new answer, and gets a new board.
*/
const boards = new WeakMap<BoardData, BoardStore>();
export function boardOf(initial: BoardData): BoardStore {
  const store = boards.get(initial) ?? boardStore(initial);
  boards.set(initial, store);
  return store;
}
