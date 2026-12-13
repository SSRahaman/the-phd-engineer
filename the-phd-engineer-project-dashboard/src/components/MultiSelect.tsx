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
  searchThreshold = 8, noun = "selected",
}: {
  values: string[];
  options: Option[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  ariaLabel?: string;
  width?: number | string;
  size?: "sm" | "md";
  /** Show the search box once there are at least this many options. */
  searchThreshold?: number;
  /** Word used in the "3 selected" summary. */
  noun?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [q, setQ] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  }, [options, q]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  // Focus the search as soon as it opens — twenty apps is a lot to scroll past.
  useEffect(() => { if (open) searchRef.current?.focus(); }, [open]);

  const toggle = (v: string) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);

  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    // >>> Enter TOGGLES and leaves the menu open — the whole point is picking several.
    else if (e.key === "Enter") { e.preventDefault(); const o = shown[active]; if (o) toggle(o.value); }
    else if (e.key === "Tab") setOpen(false);
  }

  const pad = size === "sm" ? ".3rem .5rem" : ".45rem .6rem";
  const fs = size === "sm" ? ".78rem" : ".9rem";
  // One name reads better than "1 selected"; past three, the count is the readable form.
  const chosen = options.filter((o) => values.includes(o.value));
  const summary = chosen.length === 0 ? placeholder
    : chosen.length <= 3 ? chosen.map((o) => o.label).join(", ")
    : `${chosen.length} ${noun}`;

  return (
    <div ref={rootRef} className="phd-select" style={{ width }}>
      <button
        type="button" className="input phd-select-trigger" aria-haspopup="listbox" aria-expanded={open}
        aria-label={ariaLabel} onClick={() => setOpen((o) => !o)} onKeyDown={onKey}
        style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: pad, fontSize: fs, textAlign: "left" }}
      >
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: chosen.length ? "var(--ink)" : "var(--muted)" }}>
          {summary}
        </span>
        {chosen.length > 0 && (
          <span className="chip" style={{ fontSize: ".64rem", flexShrink: 0, background: "color-mix(in srgb,var(--accent) 16%,transparent)", color: "var(--accent)", fontWeight: 600 }}>
            {chosen.length}
          </span>
        )}
        <ChevronDown size={15} className="muted" style={{ flexShrink: 0, transition: "transform .16s ease", transform: open ? "rotate(180deg)" : "none" }} />
      </button>

      {/* overflow hidden so ONLY the list scrolls — .phd-menu scrolls by default, which would carry
          the search box and the footer away with it. */}
      {open && (
        <div className="phd-menu phd-fade-in" style={{ padding: 0, maxHeight: 320, overflow: "hidden", display: "flex", flexDirection: "column" }}>
          {options.length >= searchThreshold && (
            <div style={{ display: "flex", alignItems: "center", gap: ".35rem", padding: ".4rem .55rem", borderBottom: "1px solid var(--line)" }}>
              <Search size={13} className="muted" style={{ flexShrink: 0 }} />
              <input
                ref={searchRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey}
                placeholder="Search…"
                style={{ flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", color: "var(--ink)", fontSize: ".8rem" }}
              />
              {q && <button type="button" onClick={() => setQ("")} style={{ border: 0, background: "transparent", cursor: "pointer", padding: 0, lineHeight: 1 }}><X size={12} className="muted" /></button>}
            </div>
          )}

          <ul role="listbox" aria-multiselectable tabIndex={-1} style={{ margin: 0, padding: 0, listStyle: "none", overflowY: "auto", flex: 1 }}>
            {shown.length === 0 && <li className="muted" style={{ padding: ".5rem .6rem", fontSize: ".8rem" }}>Nothing matches that.</li>}
            {shown.map((o, i) => {
              const sel = values.includes(o.value);
              return (
                <li
                  key={o.value} role="option" aria-selected={sel}
                  className={`phd-menu-item${i === active ? " is-active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  // mousedown, not click: the trigger's blur would close the menu first.
                  onMouseDown={(e) => { e.preventDefault(); toggle(o.value); }}
                  style={{ fontSize: fs }}
                >
                  <span aria-hidden style={{
                    width: 15, height: 15, borderRadius: 4, flexShrink: 0, display: "grid", placeItems: "center",
                    border: `1.5px solid ${sel ? "var(--accent)" : "var(--line)"}`,
                    background: sel ? "var(--accent)" : "transparent",
                  }}>
                    {sel && <Check size={11} style={{ color: "#fff" }} />}
                  </span>
                  <span style={{ flex: 1 }}>{o.label}</span>
                </li>
              );
            })}
          </ul>

          {options.length > 1 && (
            <div style={{ display: "flex", gap: ".4rem", alignItems: "center", padding: ".35rem .55rem", borderTop: "1px solid var(--line)" }}>
              <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .4rem", fontSize: ".72rem" }}
                onMouseDown={(e) => { e.preventDefault(); onChange(shown.map((o) => o.value)); }}>
                Select all{q ? " shown" : ""}
              </button>
              {values.length > 0 && (
                <button type="button" className="btn btn-ghost" style={{ padding: ".15rem .4rem", fontSize: ".72rem" }}
                  onMouseDown={(e) => { e.preventDefault(); onChange([]); }}>
                  Clear
                </button>
              )}
              <span className="muted" style={{ fontSize: ".7rem", marginLeft: "auto" }}>{values.length} {noun}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
