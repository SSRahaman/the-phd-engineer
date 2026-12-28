"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { keepFocus } from "./ui/keepFocus";

/*
  A click that needs ONE value — the house replacement for `window.prompt`. On the first click the
  button swaps IN PLACE for an input with its own submit and Cancel; nothing native, no overlay.
  `onSubmit` receives the trimmed value and is never called with an empty one.

  >>> Answered or given up, the button takes the focus back, as in ConfirmButton.tsx (#card1721).
*/
export function PromptButton({ onSubmit, label, placeholder, defaultValue = "", submitLabel = "Save", className = "btn", children }: {
  onSubmit: (value: string) => void;
  /** What is being asked for — the input's accessible name. */
  label: string;
  placeholder?: string;
  defaultValue?: string;
  submitLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue);
  const field = useRef<HTMLInputElement>(null), answered = useRef(false);
  const button = useCallback((el: HTMLButtonElement | null) => { if (el && answered.current) { answered.current = false; keepFocus(el); } }, []);
  const close = () => { answered.current = true; setOpen(false); };
  // What stands in the field is selected, so that typing takes its place. >>> Only when it opens: a window that comes back gives the
  // field the focus again, and the next letter would take the place of what was typed before.
  useEffect(() => { if (open) field.current?.select(); }, [open]);
  if (!open) return <button ref={button} type="button" className={className} onClick={() => { setValue(defaultValue); setOpen(true); }}>{children}</button>;
  const submit = () => { const v = value.trim(); close(); if (v) onSubmit(v); };
  return (
    <span className="cluster">
      <input ref={field} className="input input-sm w-short" autoFocus aria-label={label} placeholder={placeholder} value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } if (e.key === "Escape") { e.stopPropagation(); close(); } }} />
      <button type="button" className="btn btn-sm btn-primary" onClick={submit}>{submitLabel}</button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={close}>Cancel</button>
    </span>
  );
}
