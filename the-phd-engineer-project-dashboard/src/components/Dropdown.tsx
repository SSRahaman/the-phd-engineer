"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";

/*
  The app's own dropdown — we never ship the native <select>, whose chrome breaks
  the borderless, theme-aware UI philosophy. This is a controlled listbox: a
  trigger styled like `.input` (sunken at rest, lifts when open) + an animated
  popover. Keyboard-accessible (Enter/Space/↓ open, ↑/↓ move, Enter pick, Esc
  close), closes on outside-click, chevron rotates. Reduced-motion aware via CSS.
*/

export interface Option { value: string; label: string }

export function Dropdown({
  value, options, onChange, placeholder = "Select…", ariaLabel,
  width, size = "md", align = "left",
}: {
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  width?: number | string;
  size?: "sm" | "md";
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  useEffect(() => { if (open) setActive(Math.max(0, options.findIndex((o) => o.value === value))); }, [open, value, options]);

  const choose = (i: number) => { const o = options[i]; if (o) { onChange(o.value); setOpen(false); } };
  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); choose(active); }
    else if (e.key === "Tab") setOpen(false);
  }

  const pad = size === "sm" ? ".3rem .5rem" : ".45rem .6rem";
  const fs = size === "sm" ? ".78rem" : ".9rem";
  return (
    <div ref={rootRef} className="phd-select" style={{ width }}>
      <button
        type="button" className="input phd-select-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)} onKeyDown={onKey}
        style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: pad, fontSize: fs, textAlign: "left" }}
      >
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: current ? "var(--ink)" : "var(--muted)" }}>
          {current?.label ?? placeholder}
        </span>
        <ChevronDown size={15} className="muted" style={{ flexShrink: 0, transition: "transform .16s ease", transform: open ? "rotate(180deg)" : "none" }} />
      </button>
      {open && (
        <ul role="listbox" className={`phd-menu phd-fade-in${align === "right" ? " align-right" : ""}`} tabIndex={-1}>
          {options.map((o, i) => {
            const sel = o.value === value;
            return (
              <li
                key={o.value} role="option" aria-selected={sel}
                className={`phd-menu-item${i === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}
                style={{ fontSize: fs }}
              >
                <span style={{ flex: 1 }}>{o.label}</span>
                {sel && <Check size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
