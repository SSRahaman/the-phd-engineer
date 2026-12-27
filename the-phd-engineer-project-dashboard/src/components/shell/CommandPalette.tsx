"use client";
import {
  useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  ArrowRight, Blocks, Brain, CaseSensitive, CornerDownLeft, File, FileText, FolderGit2, Laptop, ListChecks, Map as MapIcon,
  MessagesSquare, ScrollText, Search, SquareCheckBig, SquareKanban, StickyNote, X, type LucideIcon,
} from "lucide-react";
import type { SearchKind } from "@/lib/search/rank";
import { useRuntime } from "../RuntimeProvider";
import { Kbd } from "../ui/Kbd";
import { LoadFailed, why } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { getJson } from "../ui/useFetched";
import { useHydrated } from "../ui/useHydrated";
import { useModal } from "../ui/useModal";
import { NAV_BOTTOM, NAV_GROUPS, type NavItem } from "./nav";
import { navVisible } from "./navVisible";
import {
  RECENT_KEY, announce, buildRows, groupsOf, hasWords, isMacPlatform, isOpenShortcut, listKey, move, opensNow, pushRecent,
  readAnswer, readRecents, segments, type Excerpt, type PaletteAnswer, type PaletteRow, type Recent,
} from "./paletteModel";

/*
  The command palette: ONE box that finds anything in the workspace and jumps to any page.
  Ctrl K (Cmd K on a Mac) from anywhere, or the Search button in the sidebar and the top bar.
  Design: docs/designs/search.md §8. Look and behaviour: docs/ui-spec.md §4c.

  >>> This file only DRAWS. Every decision (which rows, in which order, where a key moves the
  selection, what may be a link, how a match is marked, what a screen reader hears) is in
  paletteModel.ts and is proven there without a browser. Keep it that way: a rule added here
  cannot be tested on a machine that has no browser.

  >>> WHY focus never leaves the text field: you type, look, press Down, type again. The selected
  row is told to assistive technology with aria-activedescendant (the combobox pattern), not by
  moving focus, so typing always works and Tab has nowhere surprising to go.

  >>> RULE: a title or an excerpt is drawn as TEXT, cut into pieces by `segments()`. It is what
  people (and agents) stored in the workspace. Nothing here turns it into markup.

  >>> RULE: no new package. The dialog, the keys and the list are the house parts (useModal, Kbd,
  the tokens in globals.css §22).
*/

/** How long typing must pause before the server is asked. Short enough to feel live, long enough that a typed word is one request. */
const DEBOUNCE_MS = 120;
/** Rows asked for. One screen of results: a palette is for jumping, the lists are for browsing. */
const SHOWN = 20;

/** One icon per kind. Typed as a full Record: a new kind of thing fails to compile until it has one. */
const KIND_ICON: Record<SearchKind, LucideIcon> = {
  project: FolderGit2, board: SquareKanban, card: SquareCheckBig, note: StickyNote, doc: FileText, memory: Brain, roadmap: MapIcon,
  sop: ListChecks, cheatsheet: ScrollText, abbreviation: CaseSensitive, file: File, session: MessagesSquare, device: Laptop, skill: Blocks,
};

const noChange = () => () => {};
/** True on an Apple keyboard. False while the server renders (it cannot know), then corrected in the browser. */
export function useMac(): boolean {
  return useSyncExternalStore(noChange, () => isMacPlatform(navigator.platform), () => false);
}

/*
  >>> The recent list lives in this browser only (localStorage), never on the server: it is a
  convenience for the person at this keyboard. It holds the titles of what they opened, so
  signing out clears it (UserMenu) and a browser with storage switched off simply has no list.
*/
function loadRecents(): Recent[] {
  try { return readRecents(window.localStorage.getItem(RECENT_KEY)); } catch { return []; }
}
function saveRecents(list: Recent[]): void {
  try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* storage is off or full: nothing is lost but the shortcut */ }
}
export function clearRecents(): void {
  try { window.localStorage.removeItem(RECENT_KEY); } catch { /* same */ }
}

/**
 * Mounted once, in the shell. It owns the key that opens the palette and draws the palette while
 * it is open. `open` lives in the shell because the sidebar and the top bar open it too.
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const hydrated = useHydrated();
  const mac = useMac();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // >>> `defaultPrevented`: something under the cursor already used this key (an editor's own
      // shortcut). The palette takes only what nobody else wanted.
      if (e.defaultPrevented || e.repeat || !isOpenShortcut(e, mac)) return;
      e.preventDefault();                       // otherwise the browser's own Ctrl K (its address bar) answers too
      onOpenChange(!open);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mac, open, onOpenChange]);

  if (!open || !hydrated) return null;
  // >>> The inside is MOUNTED on open and unmounted on close, so every opening starts clean (empty
  // field, first row selected, fresh recent list) without an effect that resets state.
  return createPortal(<Palette mac={mac} onClose={() => onOpenChange(false)} />, document.body);
}

/** `turn`: which question this answers. `failed`: why there is no answer, as in `Failed` (ui/useFetched.ts), or null. */
interface Answered extends PaletteAnswer { for: string; turn: number; failed: number | null }
const NOTHING: Answered = { for: "", turn: 0, failed: null, hits: [], total: 0, partial: false, note: "" };

function Palette({ mac, onClose }: { mac: boolean; onClose: () => void }) {
  const router = useRouter();
  const { authRequired, machine } = useRuntime();
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const byKeyboard = useRef(false);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [answer, setAnswer] = useState<Answered>(NOTHING);
  const [turn, setTurn] = useState(0);            // counts "Try again"
  const [recents] = useState<Recent[]>(loadRecents);
  useModal(ref, true, onClose);

  const asked = query.trim();
  const typed = hasWords(asked);
  // >>> The answer remembers which words it is FOR. While it is for other words than the ones in
  // the field, the hits on screen are old: they stay (no flicker) but Enter will not open them.
  const stale = typed && answer.for !== asked;

  useEffect(() => {
    if (!hasWords(asked)) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      void getJson<unknown>(`/api/search?q=${encodeURIComponent(asked)}&limit=${SHOWN}`, undefined, ctl.signal).then(({ data, status }) => {
        if (ctl.signal.aborted) return;
        setAnswer({ ...(status === null ? readAnswer(data) : NOTHING), for: asked, turn, failed: status });
        if (status === null) setActive(0);
      });
    }, DEBOUNCE_MS);
    // A new keystroke cancels the wait AND the request already on its way: a slow answer for the
    // old words can never land on top of the new ones.
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, [asked, turn]);

  const pages = useMemo<NavItem[]>(() => [...NAV_GROUPS.flatMap((g) => g.items), ...NAV_BOTTOM].filter((i) => navVisible(i, { authRequired, machine })), [authRequired, machine]);
  const rows = useMemo(() => buildRows({ query: asked, hits: answer.hits, nav: pages, recents }), [asked, answer.hits, pages, recents]);
  const groups = useMemo(() => groupsOf(rows), [rows]);
  const at = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
  const optionId = (i: number) => `${listId}-o${i}`;
  const activeId = at >= 0 ? optionId(at) : undefined;
  const failed = typed && !stale && answer.failed !== null, again = answer.turn !== turn;
  const pageCount = rows.filter((r) => r.kind === "page").length;
  const total = typed ? pageCount + answer.total : rows.length;

  // Keep the selected row in view when the KEYBOARD moved it. The pointer is already on its row,
  // and scrolling under a pointer makes the list run away from it.
  useEffect(() => {
    if (!byKeyboard.current || !activeId) return;
    byKeyboard.current = false;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  function open(row: PaletteRow, newTab: boolean) {
    saveRecents(pushRecent(recents, row));
    if (newTab) window.open(row.href, "_blank", "noopener");
    else router.push(row.href);
    onClose();
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;        // Enter that confirms a composed character is not "open"
    const key = listKey(e.key, query.length > 0);
    if (key) {
      e.preventDefault();
      byKeyboard.current = true;
      setActive(move(at, rows.length, key));
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const row = rows[at];
    if (row && opensNow(row, stale)) open(row, e.ctrlKey || e.metaKey);
  }

  function onRowClick(e: ReactMouseEvent<HTMLAnchorElement>, row: PaletteRow) {
    // >>> A row IS a link. A click with a modifier is the browser's own "open in a new tab" and is
    // left to the browser; only the plain click is ours.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { saveRecents(pushRecent(recents, row)); return; }
    e.preventDefault();
    open(row, false);
  }

  const iconOf = (row: PaletteRow): LucideIcon => (row.kind === "page" ? pages.find((p) => p.href === row.href)?.icon ?? ArrowRight : KIND_ICON[row.kind]);

  return (
    <div className="dialog-backdrop palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="dialog palette" role="dialog" aria-modal="true" aria-label="Search" tabIndex={-1}>
        <div className="palette-head">
          <Search size={16} aria-hidden />
          <input
            ref={field} data-autofocus className="palette-input" type="text" role="combobox" inputMode="search" enterKeyHint="go"
            aria-label="Search the workspace" aria-autocomplete="list" aria-expanded={rows.length > 0} aria-controls={listId} aria-activedescendant={activeId}
            placeholder="Search cards, notes, docs, sessions and skills"
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} maxLength={200}
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
          />
          {stale && <Spinner label="Searching" />}
          <button type="button" className="icon-btn palette-close" aria-label="Close" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>

        {/* >>> preventDefault on mouse-down keeps focus in the field when a row (or the gap between
            rows) is pressed. The click still happens; only the focus move is cancelled. */}
        <div id={listId} className="palette-list" role="listbox" aria-label="Results" aria-busy={stale} onMouseDown={(e) => e.preventDefault()}>
          {groups.map((g) => {
            const headingId = `${listId}-g${g.from}`;
            return (
              <div key={`${g.group}:${g.from}`} role="group" aria-labelledby={headingId}>
                <div id={headingId} className="palette-group" role="presentation">{g.group}</div>
                {rows.slice(g.from, g.to).map((row, n) => {
                  const i = g.from + n;
                  const Icon = iconOf(row);
                  return (
                    <a
                      key={row.key} id={optionId(i)} href={row.href} role="option" aria-selected={i === at} tabIndex={-1} className="palette-row"
                      onMouseMove={() => { if (i !== at) setActive(i); }} onClick={(e) => onRowClick(e, row)}
                    >
                      <Icon size={16} aria-hidden />
                      <span className="palette-main">
                        <span className="palette-title"><Marked value={row.title} /></span>
                        {row.snippet && <span className="palette-snippet"><Marked value={row.snippet} /></span>}
                      </span>
                      {row.detail && <span className="palette-detail">{row.detail}</span>}
                      <CornerDownLeft size={14} aria-hidden className="palette-enter" />
                    </a>
                  );
                })}
              </div>
            );
          })}
          {typed && !stale && !failed && rows.length === 0 && <p className="palette-empty">No results for <strong>{asked}</strong>. Try fewer or different words.</p>}
          {typed && !stale && answer.note && <p className="palette-note">{answer.note}</p>}
        </div>

        {/* Not in the list: a list of results may hold nothing but results. The field gets the focus back, because the
            button goes away as soon as there is an answer. */}
        {failed && (
          <div className="palette-failed" onMouseDown={(e) => e.preventDefault()}>
            <LoadFailed what="The results" line silent stale={false} status={answer.failed!} busy={again} onRetry={() => { field.current?.focus(); setTurn((n) => n + 1); }} />
          </div>
        )}

        {/* What a screen reader hears when the list changes. Silent while the answer is on its way.
            >>> RULE: a failure too is read out here. A region that comes on the page together with its words often stays unread (#card1655). */}
        <div className="sr-only" role="status" aria-live="polite">
          {announce({ query: asked, loading: stale || again, failed: failed ? `The results could not be loaded. ${why(answer.failed!)}` : "", total, shown: rows.length, partial: answer.partial })}
        </div>

        <div className="palette-foot">
          <span className="palette-hint hide-phone"><Kbd>Up</Kbd><Kbd>Down</Kbd> to move</span>
          <span className="palette-hint hide-phone"><Kbd>Enter</Kbd> to open</span>
          <span className="palette-hint hide-phone"><Kbd>{mac ? "Cmd" : "Ctrl"} Enter</Kbd> in a new tab</span>
          <span className="palette-hint hide-phone"><Kbd>Esc</Kbd> to close</span>
          {typed && !stale && !failed && total > rows.length && <span className="palette-count">The best {rows.length} of {total}</span>}
        </div>
      </div>
    </div>
  );
}

/** An excerpt with its matches marked. Pieces are strings; React draws strings as text. */
function Marked({ value }: { value: Excerpt }) {
  return <>{segments(value).map((s, i) => (s.mark ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}</>;
}
