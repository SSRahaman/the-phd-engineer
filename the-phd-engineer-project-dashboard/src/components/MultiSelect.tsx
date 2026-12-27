"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Check, Search, X } from "lucide-react";
import type { Option } from "./Dropdown";

/*
  The multi-select sibling of `Dropdown` — same trigger, same popover, same keyboard, but the menu
  stays OPEN and each row toggles.

  >>> WHY not a row of chips: twenty bench apps laid out as chips is a wall of near-identical pills
  where the two that are selected look almost like the eighteen that are not, and the control grows
  taller than the form around it. A dropdown keeps the answer to one line — "2 selected" — and puts
  the choosing inside a scrollable, SEARCHABLE list where a tick is unambiguous.

  >>> Never a native <select multiple>: it breaks the borderless, theme-aware look the same way the
  native single select does, and its ctrl-click selection model is a usability trap.
*/

export function MultiSelect({
  values, options, onChange, placeholder = "Select…", ariaLabel, width, size = "md",
  searchThreshold = 8, noun = "selected", id,
  "aria-labelledby": labelledBy, "aria-describedby": describedBy,
}: {
  values: string[];
  options: readonly Option[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  ariaLabel?: string;
  width?: number | string;
  size?: "sm" | "md";
  /** Show the search box once there are at least this many options. */
  searchThreshold?: number;
  /** Word used in the "3 selected" summary. */
  noun?: string;
  id?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [q, setQ] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const valueId = id ? `${id}-value` : undefined;

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  }, [options, q]);

  useEffect(() => {
    if (!open) return;
    // Focus the search as soon as it opens — twenty apps is a lot to scroll past.
    searchRef.current?.focus();
    const onDoc = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);

  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); rootRef.current?.querySelector("button")?.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    // >>> Enter TOGGLES and leaves the menu open — the whole point is picking several.
    else if (e.key === "Enter") { e.preventDefault(); const o = shown[active]; if (o) toggle(o.value); }
    else if (e.key === "Tab") setOpen(false);
  }

  // One name reads better than "1 selected"; past three, the count is the readable form.
  const chosen = options.filter((o) => values.includes(o.value));
  const summary = chosen.length === 0 ? placeholder
    : chosen.length <= 3 ? chosen.map((o) => o.label).join(", ")
    : `${chosen.length} ${noun}`;

  return (
    <div ref={rootRef} className="phd-select" style={{ width }}>
      <button
        type="button" id={id} className={`input phd-select-trigger${size === "sm" ? " input-sm" : ""}`}
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy && valueId ? `${labelledBy} ${valueId}` : labelledBy}
        aria-describedby={describedBy}
        onClick={() => { setQ(""); setActive(0); setOpen((o) => !o); }} onKeyDown={onKey}
      >
        <span id={valueId} className={`grow truncate${chosen.length ? "" : " muted"}`}>{summary}</span>
        {chosen.length > 0 && <span className="count">{chosen.length}</span>}
        <ChevronDown size={14} className="muted" aria-hidden />
      </button>

      {/* The popover is a column whose LIST scrolls — `.phd-menu` scrolls as a whole by default,
          which would carry the search box and the footer away with it. */}
      {open && (
        <div className="phd-menu multi-menu">
          {options.length >= searchThreshold && (
            <div className="input-icon multi-search">
              <Search size={14} aria-hidden />
              <input
                ref={searchRef} className="input input-sm" value={q} aria-label="Search options"
                onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey} placeholder="Search"
              />
              {q && <button type="button" className="icon-btn icon-btn-sm" aria-label="Clear search" onClick={() => setQ("")}><X size={14} /></button>}
            </div>
          )}

          <ul role="listbox" aria-multiselectable tabIndex={-1} className="multi-list">
            {shown.length === 0 && <li className="menu-label">Nothing matches.</li>}
            {shown.map((o, i) => {
              const sel = values.includes(o.value);
              return (
                <li
                  key={o.value} role="option" aria-selected={sel}
                  className={`phd-menu-item${i === active ? " is-active" : ""}`}
                  onMouseMove={() => { if (i !== active) setActive(i); }}
                  // mousedown, not click: the trigger's blur would close the menu first.
                  onMouseDown={(e) => { e.preventDefault(); toggle(o.value); }}
                >
                  <span aria-hidden className="checkbox" data-checked={sel}>{sel && <Check size={11} />}</span>
                  <span className="grow">{o.label}</span>
                </li>
              );
            })}
          </ul>

          {options.length > 1 && (
            <div className="multi-foot">
              <button type="button" className="btn btn-ghost btn-sm" onMouseDown={(e) => { e.preventDefault(); onChange(shown.map((o) => o.value)); }}>
                Select all{q ? " shown" : ""}
              </button>
              {values.length > 0 && (
                <button type="button" className="btn btn-ghost btn-sm" onMouseDown={(e) => { e.preventDefault(); onChange([]); }}>Clear</button>
              )}
              <span className="meta grow multi-count">{values.length} {noun}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
