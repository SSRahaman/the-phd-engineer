"use client";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useSearchParams } from "next/navigation";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useSensor, useSensors,
  type Announcements, type DragEndEvent, type DragOverEvent, type DragStartEvent, type UniqueIdentifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { RefreshCw, Search, X } from "lucide-react";
import type { Card, CardKind } from "@/lib/store/types";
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
import { failure, send } from "./api";
import { NO_APP, cardMatches, fullIndex, inApp, laneCards, withCardMoved, type BoardData, type KindFilter } from "./model";
import { useBoard } from "./useBoard";

/*
  A project's board: lanes of cards, worked by the user AND by Claude.

  >>> RULE: cards are the only unit of work. "Tasks" and "Bugs" are not separate lists — they are
  this board, filtered by each card's `kind`. Every card shows, whatever the filter says it is.

  >>> RULE: the board is live. Claude moves a card from its terminal and it moves here; nothing
  polls (see useBoard).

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

/** Mouse and pen only — see the note on touch above. */
class MousePenSensor extends PointerSensor {
  static activators = [{
    eventName: "onPointerDown" as const,
    handler: ({ nativeEvent: e }: ReactPointerEvent) => e.isPrimary && e.button === 0 && e.pointerType !== "touch",
  }];
}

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
  const { board, openCards, setBoard, loading, failed, reload, hold, release } = state;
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
  const visible = useMemo(() => {
    const by = new Map<string, Card[]>();
    for (const l of lanes) by.set(l.id, laneCards(board, l.id).filter((c) => cardMatches(c, filter)));
    return by;
  }, [board, lanes, filter]);

  // ── the open card ──
  const [cardId, setCardId] = useCardParam();
  const selected = cardId ? board.cards.find((c) => c.id === cardId) ?? null : null;

  // ── moving ──
  const [dragId, setDragId] = useState<string | null>(null);
  const [overLane, setOverLane] = useState<string | null>(null);
  const before = useRef<BoardData | null>(null);
  const dragging = useRef(false);
  const dragEndedAt = useRef(0);
  const dragCard = dragId ? board.cards.find((c) => c.id === dragId) ?? null : null;

  // The project keeps its board mounted across tabs. Release an interrupted drag on tab exit.
  useEffect(() => () => {
    if (dragging.current) {
      release();
      void reload();
    }
  }, [release, reload]);

  const laneOf = useCallback((id: UniqueIdentifier | undefined | null): string | null => {
    if (id == null) return null;
    if (lanes.some((l) => l.id === id)) return String(id);
    return board.cards.find((c) => c.id === id)?.columnId ?? null;
  }, [lanes, board.cards]);

  /** Send a move the screen already shows; on failure put the truth back. */
  const commit = useCallback(async (cardId: string, toLaneId: string, toPosition: number, note?: string): Promise<boolean> => {
    const reply = await send("PATCH", `/api/cards/${cardId}`, { toColumnId: toLaneId, toPosition, note });
    if (!reply.ok) toast(failure("The card was not moved.", reply), "error");
    void reload();
    return reply.ok;
  }, [reload]);

  /** Move a card to the end of a lane — "Move to…", the drawer's Lane field, Accept, Reopen. */
  const moveTo = useCallback((card: Card, toLaneId: string, note?: string): Promise<boolean> => {
    if (card.columnId === toLaneId) return Promise.resolve(true);
    const position = laneCards(board, toLaneId).length;
    setBoard((b) => withCardMoved(b, card.id, toLaneId, position));
    return commit(card.id, toLaneId, position, note);
  }, [board, setBoard, commit]);

  const sensors = useSensors(
    useSensor(MousePenSensor, { activationConstraint: { distance: 6 } }),
    // Space picks up and drops; Enter is left alone so it still opens the card.
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );

  function onDragStart(e: DragStartEvent) {
    hold();
    dragging.current = true;
    before.current = board;
    setDragId(String(e.active.id));
    setOverLane(laneOf(e.active.id));
  }
  // Crossing into another lane moves the card there at once, so the lane makes room for it.
  function onDragOver(e: DragOverEvent) {
    const id = String(e.active.id);
    const to = laneOf(e.over?.id);
    setOverLane(to);
    const from = laneOf(id);
    if (!to || !from || from === to) return;
    const shown = visible.get(to) ?? [];
    const at = shown.findIndex((c) => c.id === e.over?.id);
    const position = fullIndex(laneCards(board, to), shown, at < 0 ? shown.length : at, id);
    setBoard((b) => withCardMoved(b, id, to, position));
  }
  function endDrag() {
    dragging.current = false;
    dragEndedAt.current = performance.now();
    setDragId(null);
    setOverLane(null);
    release();
  }
  function onDragEnd(e: DragEndEvent) {
    const id = String(e.active.id);
    const start = before.current;
    const to = laneOf(e.over?.id);
    endDrag();
    if (!start) return;
    if (!to) { setBoard(start); return; }
    const shown = visible.get(to) ?? [];
    const overAt = shown.findIndex((c) => c.id === e.over?.id);
    // Dropped on the lane itself (not on a card): keep the place the card already has there, else the end.
    const mineAt = shown.findIndex((c) => c.id === id);
    const visibleIndex = overAt >= 0 ? overAt : mineAt >= 0 ? mineAt : shown.length;
    const position = fullIndex(laneCards(board, to), shown, visibleIndex, id);
    const was = laneCards(start, to).findIndex((c) => c.id === id);
    const cameFrom = start.cards.find((c) => c.id === id)?.columnId;
    if (cameFrom === to && was === position) { setBoard(start); return; }
    setBoard((b) => withCardMoved(b, id, to, position));
    void commit(id, to, position);
  }
  function onDragCancel() {
    const start = before.current;
    endDrag();
    if (start) setBoard(start);
  }

  // A click that ends a drag (pointer up over the same card, or the Space that drops it) is not "open".
  const open = useCallback((card: Card) => {
    if (dragging.current || performance.now() - dragEndedAt.current < 400) return;
    setCardId(card.id);
  }, [setCardId]);

  const laneName = (id: UniqueIdentifier | undefined | null) => lanes.find((l) => l.id === laneOf(id))?.title ?? "the board";
  const cardName = (id: UniqueIdentifier) => board.cards.find((c) => c.id === id)?.title ?? "the card";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${cardName(active.id)} in ${laneName(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${cardName(active.id)} is over ${laneName(over.id)}.` : undefined),
    onDragEnd: ({ active, over }) => (over ? `Dropped ${cardName(active.id)} in ${laneName(over.id)}.` : `${cardName(active.id)} was put back.`),
    onDragCancel: ({ active }) => `Move cancelled. ${cardName(active.id)} was put back.`,
  };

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
      disabled={loading || !!dragId} aria-label="Refresh board" aria-busy={loading}>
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
        id="board" sensors={sensors} collisionDetection={closestCorners}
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
              cards={visible.get(lane.id) ?? []}
              total={board.cards.filter((c) => c.columnId === lane.id).length}
              filtered={filtered} dropTarget={!!dragId && overLane === lane.id}
              selectedId={selected?.id ?? null} defaultKind={addKind} app={addApp}
              onOpen={open} onMove={(card, to) => void moveTo(card, to)} onChanged={() => void reload()}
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
