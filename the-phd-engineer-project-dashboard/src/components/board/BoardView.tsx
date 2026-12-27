"use client";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  DndContext, DragOverlay, KeyboardSensor, useSensor, useSensors,
  type Announcements, type DragCancelEvent, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { RefreshCw, Search, X } from "lucide-react";
import type { CardInfo, CardKind } from "@/lib/store/types";
import { plural } from "@/lib/fmt";
import { PageHeader } from "../ui/PageHeader";
import { useBenchApps } from "../AppScope";
import { Dropdown } from "../Dropdown";
import { toast } from "../Toaster";
import { EmptyState } from "../ui/EmptyState";
import { Spinner } from "../ui/Spinner";
import { SubTabs, useTabParam } from "../ui/Tabs";
import { CardDrawer } from "./CardDrawer";
import { CardFace } from "./CardFace";
import { Lane } from "./Lane";
import { failure } from "./api";
import { byArrow, laneThenCard, MousePenSensor, under } from "./drag";
import { LANE_STEP, NO_APP, cardMatches, dropMove, fullIndex, inApp, laneCards, placeOver, placeText, withMoves, type BoardData, type KindFilter, type Move } from "./model";
import { useBoard } from "./useBoard";

/*
  A project's board: lanes of cards, worked by the user AND by Claude.

  >>> RULE: cards are the only unit of work. "Tasks" and "Bugs" are not separate lists — they are
  this board, filtered by each card's `kind`. Every card shows, whatever the filter says it is.

  >>> RULE: nothing polls. The board is read again after a change made here, when its reader comes back
  to the tab, and on Refresh (see useBoard). It follows Claude's moves as they happen only where
  live updates are on (PHD_LIVE_UPDATES=1), so what is on screen may be old: a save must not rely on it.

  >>> Moving a card has three routes, because no single one works everywhere:
    · drag with a mouse or pen;
    · keyboard — Space picks a card up, arrows move it, Space drops, Esc cancels;
    · "Move to…" on the card (touch widths) and "Lane" in the card's drawer.
  Dragging is NOT offered to a finger: it fights the sideways scroll of the lanes and the
  long-press that selects text, and loses to both.

  >>> What is open, the filter and the search live in the URL (`?card=`, `?kind=`), so a card can
  be linked to and a reload keeps your place.
*/

const KIND_TABS = [{ id: "all", label: "All" }, { id: "task", label: "Tasks" }, { id: "bug", label: "Bugs" }] as const;

/** `?card=` — the open card. Opening adds a history entry so Back closes it (a full-screen sheet on a phone). */
function useCardParam(): [string | null, (id: string | null) => void] {
  const id = useSearchParams().get("card");
  const pushed = useRef(false);
  const set = useCallback((next: string | null) => {
    const url = new URL(window.location.href);
    const has = url.searchParams.has("card");
    if (next) {
      if (url.searchParams.get("card") === next) return;
      url.searchParams.set("card", next);
      if (has) window.history.replaceState(null, "", url);
      else { window.history.pushState(null, "", url); pushed.current = true; }
      return;
    }
    if (!has) return;
    // Opened from this page: go back to the entry before it, so Back does not reopen the card.
    if (pushed.current) { pushed.current = false; window.history.back(); return; }
    url.searchParams.delete("card");
    window.history.replaceState(null, "", url);
  }, []);
  return [id, set];
}

type BoardProps = { state: ReturnType<typeof useBoard>; isBench?: boolean };

export function StandaloneBoard({ initial, back, isBench }: {
  initial: BoardData; back: { href: string; label: string }; isBench?: boolean;
}) {
  const state = useBoard(initial);
  return (
    <>
      <PageHeader title={state.board.title} back={back}
        meta={<span aria-live="polite">{plural(state.openCards.length, "open card")}</span>} />
      <BoardView state={state} isBench={isBench} />
    </>
  );
}

export function BoardView(props: BoardProps) {
  // useSearchParams needs a Suspense boundary wherever a page is prerendered.
  return <Suspense fallback={<p className="muted row"><Spinner /> Loading the board</p>}><Board {...props} /></Suspense>;
}

function Board({ state, isBench = false }: BoardProps) {
  const { openCards, loading, failed, reload, move, hold, release } = state;
  // >>> RULE: the card in the hand is only DRAWN in the lane it was carried to. Nothing is moved before it is dropped,
  // so Escape, a changed tab or a new answer of the server leaves nothing to put back.
  const [inHand, setInHand] = useState<Move | null>(null);
  const board = useMemo(() => (inHand ? withMoves(state.board, [inHand]) : state.board), [state.board, inHand]);
  const lanes = board.columns;

  // ── what is shown ──
  const [kind, setKind] = useTabParam<KindFilter>("kind", KIND_TABS, "all");
  const [app, setApp] = useState("");
  const [query, setQuery] = useState("");
  const benchApps = useBenchApps(isBench ? board.projectId : null);
  // Apps the bench reports, plus any a card still names (an app can leave the bench; its cards remain).
  const apps = useMemo(() => {
    const seen = new Set(benchApps);
    for (const c of board.cards) if (c.appRef) seen.add(c.appRef);
    return [...seen].sort();
  }, [benchApps, board.cards]);
  const filter = useMemo(() => ({ kind, app, query }), [kind, app, query]);
  const filtered = kind !== "all" || !!app || !!query.trim();
  // >>> Counts describe open work. Keep every lane searchable, including UAT and Done.
  const inScope = useMemo(() => openCards.filter((c) => inApp(c, app)), [openCards, app]);
  const tabs = KIND_TABS.map((t) => ({ ...t, count: t.id === "all" ? inScope.length : inScope.filter((c) => c.kind === t.id).length }));
  const visibleIn = useCallback((b: BoardData, laneId: string) => laneCards(b, laneId).filter((c) => cardMatches(c, filter)), [filter]);
  const visible = useMemo(() => new Map(lanes.map((l) => [l.id, visibleIn(board, l.id)])), [board, lanes, visibleIn]);

  /*
    >>> WHY a lane draws only its first cards: each one is a drag target with a menu of its own. A
    board with 1,300 of them took a third of a second to appear, and as long again after a search was
    cleared. Every card is still counted, searched and filtered.
  */
  const [drawn, setDrawn] = useState<Readonly<Record<string, number>>>({});
  const limitOf = (laneId: string) => drawn[laneId] ?? LANE_STEP;
  const showUpTo = (laneId: string, n: number) => setDrawn((d) => ({ ...d, [laneId]: Math.max(n, d[laneId] ?? LANE_STEP) }));

  // ── the open card ──
  const [cardId, setCardId] = useCardParam();
  const selected = cardId ? board.cards.find((c) => c.id === cardId) ?? null : null;

  // >>> RULE: a card that somebody else deleted takes its open panel with it, and that is said. In silence it looked as
  // if the words typed in it were lost. They are kept (docs/drafts.md), and are there again with the restored card.
  const lastOpen = useRef<CardInfo | null>(null);
  useEffect(() => {
    const before = lastOpen.current;
    lastOpen.current = selected;
    if (!before || selected || before.id !== cardId) return;
    setCardId(null);
    toast(`#${before.ref || before.id.slice(0, 8)} was deleted. Restore it from the Bin to open it again, with what you typed.`, "warning");
  }, [selected, cardId, setCardId]);

  // ── moving ──
  const dragging = useRef(false);
  const dragEndedAt = useRef(0);
  const dragCard = inHand ? board.cards.find((c) => c.id === inHand.cardId) ?? null : null;

  /*
    >>> RULE: leaving the board ends the drag as Escape does. dnd-kit goes on listening when its page is gone: the next
    Space, typed on another tab, was swallowed and saved the card in the lane it had been carried to (#card1371). It
    gives a drag up when the window changes its size, and there is no other way to tell it.
  */
  useEffect(() => () => {
    if (!dragging.current) return;
    release(); // the project keeps its board while another tab is shown
    setTimeout(() => window.dispatchEvent(new Event("resize")));
  }, [release]);

  /**
   * The cards a lane draws. The card in the hand counts as one more, or a lane at its limit would drop it from the
   * screen mid-drag. >>> RULE: a drop is placed among THESE, never among cards the person cannot see.
   */
  const drawnIn = (laneId: string): CardInfo[] => (visible.get(laneId) ?? []).slice(0, limitOf(laneId) + (inHand?.laneId === laneId ? 1 : 0));

  /**
   * Make a move, and say so when it is refused: the board has put the card back by then. The message says what the
   * screen did. An answer can be lost after the server moved the card, and then the next one shows it there.
   */
  const make = useCallback(async (m: Move, note?: string): Promise<boolean> => {
    const reply = await move(m, note);
    if (!reply.ok) toast(failure("The card was put back where it was.", reply), "error");
    return reply.ok;
  }, [move]);

  /** Move a card to the end of a lane — the drawer's Lane field, Accept, Reopen, and "Move to…" (`sendTo`). */
  const moveTo = useCallback((card: CardInfo, toLaneId: string, note?: string): Promise<boolean> =>
    card.columnId === toLaneId ? Promise.resolve(true) : make({ cardId: card.id, laneId: toLaneId, at: "end" }, note), [make]);

  /**
   * "Move to…" on a card. The button that was pressed goes away with it: the person goes on at the card that takes its
   * place, and a screen reader is told where the card is.
   */
  const [moved, setMoved] = useState("");
  function sendTo(card: CardInfo, toLaneId: string) {
    const from = track.current?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(card.columnId)}"]`);
    const at = (visible.get(card.columnId) ?? []).indexOf(card), there = visible.get(toLaneId) ?? [];
    setMoved(`Moved ${card.title}. ${placeText(there, card.id, there.length, lanes.find((l) => l.id === toLaneId)?.title ?? "the board")}`);
    void moveTo(card, toLaneId);
    requestAnimationFrame(() => {
      const left = from?.querySelectorAll<HTMLElement>(".card-open") ?? [];
      (left[at] ?? left[at - 1] ?? from?.querySelector<HTMLElement>(".lane-head button"))?.focus();
    });
  }

  const sensors = useSensors(
    useSensor(MousePenSensor, { activationConstraint: { distance: 6 } }),
    // Space picks up and drops; Enter is left alone so it still opens the card. No smooth scrolling: the next arrow
    // key starts from where the lane has scrolled to so far, and a key held down lost steps.
    useSensor(KeyboardSensor, { coordinateGetter: byArrow, scrollBehavior: "auto", keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );

  /**
   * Where the card is, for a screen reader: dnd-kit asks for these words right after each handler below.
   * A step that did not change the place says nothing, or the first one would replace "Picked up".
   */
  const said = useRef("");
  function tell(laneId: string, at: number, cardId: string, what = "") {
    const place = placeText(visible.get(laneId) ?? [], cardId, at, lanes.find((l) => l.id === laneId)?.title ?? "the board");
    if (what || !said.current.endsWith(place)) said.current = what + place;
  }
  /** The arrow keys go from card to card, so the lane they are in draws more before its last one is reached. */
  function drawAhead(e: DragStartEvent, laneId: string, at: number) {
    if (e.activatorEvent instanceof KeyboardEvent && at + 1 >= limitOf(laneId)) showUpTo(laneId, limitOf(laneId) + LANE_STEP);
  }
  /** A card and its place among the visible ones, on the board without the hand. */
  function atRest(id: string) {
    const card = state.board.cards.find((c) => c.id === id);
    return card ? { card, at: visibleIn(state.board, card.columnId).indexOf(card) } : null;
  }

  function onDragStart(e: DragStartEvent) {
    const rest = atRest(String(e.active.id));
    if (!rest) return;
    const { card, at } = rest, laneId = card.columnId;
    hold();
    dragging.current = true;
    setInHand({ cardId: card.id, laneId, at: laneCards(board, laneId).indexOf(card) });
    drawAhead(e, laneId, at);
    tell(laneId, at, card.id, `Picked up ${card.title}. `);
  }
  function onDragOver(e: DragOverEvent) {
    const over = under(e);
    if (!over || !inHand) return;
    const { laneId } = over, { cardId } = inHand, shown = drawnIn(laneId), at = placeOver(shown, over, cardId);
    drawAhead(e, laneId, at);
    tell(laneId, at, cardId);
    // Crossing into another lane draws the card there at once, so the lane makes room for it.
    if (laneId !== inHand.laneId) setInHand({ cardId, laneId, at: fullIndex(laneCards(board, laneId), shown, at, cardId) });
  }
  function onDragEnd(e: DragEndEvent) {
    const over = under(e), rest = atRest(String(e.active.id));
    if (over && rest) {
      const { laneId } = over, cardId = rest.card.id, at = placeOver(drawnIn(laneId), over, cardId);
      const made = dropMove(state.board, visibleIn(state.board, laneId), cardId, laneId, at);
      showUpTo(laneId, at + 1); // a card dropped below the last one stays on screen
      tell(laneId, at, cardId, `Dropped ${rest.card.title}. `);
      if (made) void make(made);
    }
    endDrag();
  }
  function onDragCancel(e: DragCancelEvent) {
    const rest = atRest(String(e.active.id));
    if (rest) tell(rest.card.columnId, rest.at, rest.card.id, `Move cancelled. ${rest.card.title} is back. `);
    endDrag();
  }
  function endDrag() {
    dragging.current = false;
    dragEndedAt.current = performance.now();
    setInHand(null);
    release();
  }

  // A click that ends a drag (pointer up over the same card, or the Space that drops it) is not "open".
  const open = useCallback((card: CardInfo) => {
    if (dragging.current || performance.now() - dragEndedAt.current < 400) return;
    setCardId(card.id);
  }, [setCardId]);

  const words = () => said.current;
  const announcements: Announcements = { onDragStart: words, onDragOver: words, onDragEnd: words, onDragCancel: words };

  // ── phone: jump to a lane ──
  const track = useRef<HTMLDivElement>(null);
  const [atLane, setAtLane] = useState<string | null>(null);
  const frame = useRef(0);
  function onScroll() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = track.current;
      if (!el) return;
      const left = el.getBoundingClientRect().left;
      let best: string | null = null, gap = Infinity;
      for (const lane of el.querySelectorAll<HTMLElement>("[data-lane]")) {
        const d = Math.abs(lane.getBoundingClientRect().left - left);
        if (d < gap) { gap = d; best = lane.dataset.lane ?? null; }
      }
      setAtLane(best);
    });
  }
  function jumpTo(laneId: string) {
    const lane = track.current?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(laneId)}"]`);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    lane?.scrollIntoView({ behavior: calm ? "auto" : "smooth", inline: "start", block: "nearest" });
  }

  const refresh = (
    <button type="button" className="btn btn-sm" onClick={() => void reload()}
      disabled={loading || !!inHand} aria-label="Refresh board" aria-busy={loading}>
      {loading ? <Spinner label="Updating the board" /> : <RefreshCw size={14} aria-hidden />} Refresh
    </button>
  );
  const warning = failed && <span role="status" className="muted">Couldn’t refresh. Showing the last board.</span>;

  if (lanes.length === 0) {
    return <div className="panel">{refresh}{warning}<EmptyState title="This board has no lanes." body="A board gets its lanes when its project is created. Create the project again, or ask Claude to set the board up." /></div>;
  }

  const addKind: CardKind | null = kind === "all" ? null : kind;
  const addApp = app && app !== NO_APP ? app : "";

  return (
    <>
      <p className="sr-only" role="status">{moved}</p>
      <div className="board-toolbar">
        <SubTabs tabs={tabs} value={kind} onChange={(id) => setKind(id as KindFilter)} label="Show" />
        {isBench && apps.length > 0 && (
          <Dropdown value={app} onChange={setApp} size="sm" width={180} ariaLabel="App"
            options={[{ value: "", label: "All apps" }, ...apps.map((a) => ({ value: a, label: a })), { value: NO_APP, label: "No app" }]} />
        )}
        <span className="compact-only">
          <Dropdown value={atLane ?? lanes[0].id} onChange={jumpTo} size="sm" width={168} ariaLabel="Jump to lane"
            options={lanes.map((l) => ({ value: l.id, label: `${l.title} (${visible.get(l.id)?.length ?? 0})` }))} />
        </span>
        <span className="grow" />
        {warning}
        {refresh}
        <div className="input-icon board-search">
          <Search size={14} aria-hidden />
          <input className="input input-sm" type="search" placeholder="Search cards" aria-label="Search cards" value={query}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); } }} />
          {query && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setQuery("")}><X size={14} /></button>}
        </div>
      </div>

      {/* `id` keeps the ids dnd-kit generates the same on the server and in the browser (it counts otherwise). */}
      <DndContext
        id="board" sensors={sensors} collisionDetection={laneThenCard}
        onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={onDragCancel}
        accessibility={{
          announcements,
          screenReaderInstructions: { draggable: "Press Enter to open the card. To move it, press Space to pick it up, use the arrow keys, then press Space to drop it or Escape to cancel." },
        }}
      >
        <div ref={track} className="board" onScroll={onScroll}>
          {lanes.map((lane) => (
            <Lane
              key={lane.id} lane={lane} lanes={lanes}
              cards={drawnIn(lane.id)} matching={visible.get(lane.id)?.length ?? 0}
              onMore={(all) => showUpTo(lane.id, all ? Infinity : limitOf(lane.id) + LANE_STEP)}
              total={board.cards.filter((c) => c.columnId === lane.id).length}
              filtered={filtered} dropTarget={inHand?.laneId === lane.id}
              selectedId={selected?.id ?? null} defaultKind={addKind} app={addApp}
              onOpen={open} onMove={sendTo} onChanged={() => void reload()}
            />
          ))}
        </div>
        {/* The card under the pointer. No drop animation: the card is already where it was dropped. */}
        <DragOverlay dropAnimation={null}>
          {dragCard && <div className="card-tile is-overlay"><div className="card-open"><CardFace card={dragCard} /></div></div>}
        </DragOverlay>
      </DndContext>

      <CardDrawer card={selected} lanes={lanes} apps={isBench ? apps : []} projectId={board.projectId}
        onClose={() => setCardId(null)} onChanged={() => void reload()} onMove={moveTo} />
    </>
  );
}
