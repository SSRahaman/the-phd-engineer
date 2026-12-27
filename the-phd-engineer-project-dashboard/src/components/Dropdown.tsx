"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";

/*
  The app's own dropdown — we never ship the native <select>, whose chrome breaks
  the borderless, theme-aware UI philosophy. This is a controlled listbox: a
  trigger styled like `.input` (sunken at rest, lifts when open) + a popover.
  Keyboard-accessible (Enter/Space/Down open, Up/Down move, Enter picks, Esc
  closes), closes on outside-click.

  >>> It is a select-only COMBOBOX to assistive tech (`role="combobox"` on the trigger, which keeps
  focus; `aria-activedescendant` names the highlighted option) — the role a screen reader
  announces as "pop-up, <value>", and the one that may carry `aria-invalid` inside a `Field`.

  >>> Inside a `Field` the trigger is named by the field's label AND its own current value
  ("Built on, Next.js") — a label alone would hide what is selected from a screen reader.
*/

export interface Option { value: string; label: string }

export function Dropdown({
  value, options, onChange, placeholder = "Select…", ariaLabel,
  width, size = "md", align = "left", id, disabled,
  "aria-labelledby": labelledBy, "aria-describedby": describedBy, "aria-invalid": invalid,
}: {
  value: string;
  options: readonly Option[];
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  width?: number | string;
  size?: "sm" | "md";
  align?: "left" | "right";
  id?: string;
  disabled?: boolean;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);
  const valueId = id ? `${id}-value` : undefined;
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // The list can be longer than its box: the highlighted option stays in view, as in the search palette.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const show = () => { setActive(Math.max(0, options.findIndex((o) => o.value === value))); setOpen(true); };
  const choose = (i: number) => { const o = options[i]; if (o) { onChange(o.value); setOpen(false); } };
  function onKey(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); show(); }
      return;
    }
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(active); }
    else if (e.key === "Tab") setOpen(false);
  }

  return (
    <div ref={rootRef} className="phd-select" style={{ width }}>
      <button
        type="button" id={id} disabled={disabled}
        className={`input phd-select-trigger${size === "sm" ? " input-sm" : ""}`}
        role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy && valueId ? `${labelledBy} ${valueId}` : labelledBy}
        aria-describedby={describedBy} aria-invalid={invalid}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}
      >
        <span id={valueId} className={`grow truncate${current ? "" : " muted"}`}>{current?.label ?? placeholder}</span>
        <ChevronDown size={14} className="muted" aria-hidden />
      </button>
      {open && (
        <ul id={listId} role="listbox" className={`phd-menu${align === "right" ? " align-right" : ""}`} tabIndex={-1}>
          {options.map((o, i) => {
            const sel = o.value === value;
            return (
              <li
                key={o.value} id={`${listId}-${i}`} role="option" aria-selected={sel}
                className={`phd-menu-item${i === active ? " is-active" : ""}`}
                // mousedown, not click: the trigger's blur would close the menu first.
                onMouseMove={() => { if (i !== active) setActive(i); }} onMouseDown={(e) => { e.preventDefault(); choose(i); }}
              >
                <span className="grow">{o.label}</span>
                {sel && <Check size={14} aria-hidden />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
