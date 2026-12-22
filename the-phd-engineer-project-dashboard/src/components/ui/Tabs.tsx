"use client";
import { Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/*
  Tabs — ONE row that scrolls sideways and never wraps (`.tabs`), and the segmented variant for a
  second level (`.subtabs`). Same API for both.

  >>> URL sync. A tab that only lives in component state is lost on reload and cannot be linked to.
  Two ways to keep it in the URL, pick one:
    · `const [tab, setTab] = useTabParam("tab", TABS, "overview")` and pass `value` / `onChange` —
      the URL is the state, so the right tab is in the first paint;
    · keep your own state and pass `param="tab"` — the bar writes the URL on change and adopts the
      URL's value after mount.
  Both write with `history.replaceState`: switching tabs asks the server nothing and does not add
  a history entry (Back leaves the page instead of walking through tabs).

  >>> Keyboard: the bar is one Tab stop; Left / Right / Home / End move and select.
*/

export interface TabItem { id: string; label: ReactNode; count?: number }

interface TabsProps {
  tabs: readonly TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Query parameter to mirror the selection in, e.g. "tab". */
  param?: string;
  /** Accessible name of the bar, e.g. "Project sections". */
  label?: string;
  /** When set, each tab gets `id="{idBase}-tab-{id}"` and `aria-controls="{idBase}-panel-{id}"`. */
  idBase?: string;
}

function writeParam(param: string, value: string): void {
  const url = new URL(window.location.href);
  if (url.searchParams.get(param) === value) return;
  url.searchParams.set(param, value);
  url.hash = ""; // a heading belongs to the tab that was left
  window.history.replaceState(null, "", url);
}

/** The selected tab, read from (and written to) `?{param}=`. Falls back when the URL has none or an unknown one. */
export function useTabParam<T extends string>(param: string, tabs: readonly { id: T }[], fallback: T): [T, (id: T) => void] {
  const fromUrl = useSearchParams().get(param);
  const value = tabs.some((t) => t.id === fromUrl) ? (fromUrl as T) : fallback;
  const set = useCallback((id: T) => writeParam(param, id), [param]);
  return [value, set];
}

function TabList({ tabs, value, onChange, label, idBase, variant }: TabsProps & { variant: "tabs" | "subtabs" }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ start: false, end: false });
  const item = variant === "tabs" ? "tab" : "subtab";

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Bring the selected tab into view by scrolling the BAR only — never the page.
  useEffect(() => {
    const el = scroller.current;
    const tab = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !tab) return;
    const left = tab.offsetLeft - 24, right = tab.offsetLeft + tab.offsetWidth + 24;
    if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left);
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  }, [value]);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((t) => t.id === value);
    const next =
      e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (next < 0 || !tabs[next]) return;
    e.preventDefault();
    onChange(tabs[next].id);
    scroller.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  const list = (
    <div ref={scroller} className={variant} role="tablist" aria-label={label} onKeyDown={onKey} onScroll={measure}>
      {tabs.map((t) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id} type="button" role="tab" className={item}
            id={idBase ? `${idBase}-tab-${t.id}` : undefined}
            aria-controls={idBase ? `${idBase}-panel-${t.id}` : undefined}
            aria-selected={selected} tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
          >
            {t.label}
            {t.count !== undefined && <span className="count">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
  if (variant === "subtabs") return list;
  return <div className="tabs-wrap" data-fade-start={fade.start} data-fade-end={fade.end}>{list}</div>;
}

/** Reads `?{param}=` once the page is in the browser and hands a differing value to the owner. */
function UrlTabs(props: TabsProps & { variant: "tabs" | "subtabs"; param: string }) {
  const { tabs, value, onChange, param } = props;
  const pathname = usePathname();
  const fromUrl = useSearchParams().get(param);
  const wanted = fromUrl && fromUrl !== value && tabs.some((t) => t.id === fromUrl) ? fromUrl : null;
  // The latest values, read by the effect below without making it re-run when they change.
  const latest = useRef({ onChange, wanted });
  useEffect(() => { latest.current = { onChange, wanted }; });
  // Only on arrival at a URL — afterwards the owner's state leads and the URL follows it.
  useEffect(() => {
    const now = latest.current;
    if (now.wanted) now.onChange(now.wanted);
  }, [pathname]);
  return <TabList {...props} onChange={(id) => { writeParam(param, id); onChange(id); }} />;
}

function Bar(props: TabsProps & { variant: "tabs" | "subtabs" }) {
  if (!props.param) return <TabList {...props} />;
  // useSearchParams needs a Suspense boundary on a prerendered page; the fallback is the bar itself.
  return <Suspense fallback={<TabList {...props} />}><UrlTabs {...props} param={props.param} /></Suspense>;
}

/** Primary tabs: muted labels, the selected one ink with a 2px ink underline. */
export function Tabs(props: TabsProps) {
  return <Bar {...props} variant="tabs" />;
}

/** Second-level tabs, segmented: a sunken track, the selected segment on the surface. */
export function SubTabs(props: TabsProps) {
  return <Bar {...props} variant="subtabs" />;
}
