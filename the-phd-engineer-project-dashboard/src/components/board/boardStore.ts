import { noAnswer, refused } from "@/lib/liveConnection";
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

/** The last move of each board on its way to the server. By the board, because a page that was left goes on sending. */
const onTheWay = new Map<string, Promise<Reply>>();

export function boardStore(initial: BoardData) {
  let state: BoardState = { board: initial, loading: false, failed: false };
  let answer = initial;
  let moves: (Move & { saved: boolean })[] = [];
  let asked = 0, held = false, wanted = false, left = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readers = new Set<() => void>();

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
    const next = await fetch(`/api/boards/${initial.id}?list=1`, { cache: "no-store", signal: AbortSignal.timeout(LIMIT_MS) })
      .then((r) => { if (r.status === 401) refused(); return r.ok ? (r.json() as Promise<BoardData>) : null; }, () => { noAnswer(); return null; }).catch(() => null);
    if (mine !== asked) return;
    set({ loading: false, failed: !next });
    if (!next) return;
    answer = next;
    moves = moves.filter((m) => !known.includes(m));
    if (!held) draw();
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
    const before = onTheWay.get(initial.id), sent = before ? before.then(go) : go();
    onTheWay.set(initial.id, sent);
    window.addEventListener("pagehide", go);
    const reply = await sent;
    window.removeEventListener("pagehide", go);
    if (onTheWay.get(initial.id) === sent) onTheWay.delete(initial.id);
    if (reply.ok) mine.saved = true;
    else { moves = moves.filter((x) => x !== mine); draw(); }
    if (readers.size && moves.every((x) => x.saved)) void reload();
    return reply;
  }

  return {
    state: () => state,
    subscribe(read: () => void) {
      readers.add(read);
      const others = moves.every((m) => m.saved) && onTheWay.get(initial.id); // moves of another page, which this one does not know
      if (others) void others.then(() => { if (readers.size) schedule(); });
      else if (left) schedule(); // back on the screen: things may have changed while nobody looked
      left = false;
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
