"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { keepFocus } from "./ui/keepFocus";
import { useFocusBack } from "./ui/useFocusBack";

/*
  A click that needs ONE value — the house replacement for `window.prompt`. On the first click the
  button swaps IN PLACE for an input with its own submit and Cancel; nothing native, no overlay.
  `onSubmit` receives the trimmed value and is never called with an empty one.

  >>> RULE: when the value goes to the server, `onSubmit` answers whether it was saved. The input stays with the words until then,
  and after `false`: a name that was refused, or sent into a broken line, had to be typed again (#card1796). `onSubmit` says why.
  >>> Answered or given up, the button takes the focus back, as in ConfirmButton.tsx (#card1721). Not from somebody who went on
  to another field while the server was working.
*/
export function PromptButton({ onSubmit, label, placeholder, defaultValue = "", maxLength, submitLabel = "Save", className = "btn", children }: {
  onSubmit: (value: string) => void | Promise<boolean>;
  /** What is being asked for — the input's accessible name. */
  label: string;
  placeholder?: string;
  defaultValue?: string;
  /** What the server takes. The shell tells of a paste that is longer, and of a field that is full (ui/fieldLimits.ts). */
  maxLength?: number;
  submitLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null), [part, button, closing] = useFocusBack<HTMLSpanElement>();
  const close = () => { closing(); setOpen(false); };
  // What stands in the field is selected, so that typing takes its place. >>> Only when it opens: a window that comes back gives the
  // field the focus again, and the next letter would take the place of what was typed before.
  useEffect(() => { if (open) field.current?.select(); }, [open]);
  if (!open) return <button ref={button} type="button" className={className} onClick={() => { setValue(defaultValue); setOpen(true); }}>{children}</button>;
  const submit = async () => {
    const v = value.trim();
    if (busy) return;
    if (v) {
      setBusy(true);
      const saved = await onSubmit(v);
      setBusy(false);
      if (saved === false) return;
    }
    close();
  };
  return (
    <span ref={part} className="cluster">
      <input ref={field} className="input input-sm w-short" autoFocus aria-label={label} placeholder={placeholder} maxLength={maxLength} value={value} readOnly={busy}
        onChange={(e) => setValue(e.target.value)}
        // A product that was added opens in place of the list, and the field goes with it. What stands there then is `ref={takeFocus}`, as in TagField.tsx.
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); keepFocus(e.currentTarget); void submit(); } if (e.key === "Escape") { e.stopPropagation(); if (!busy) close(); } }} />
      <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void submit()}>{submitLabel}</button>
      <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={close}>Cancel</button>
    </span>
  );
}
