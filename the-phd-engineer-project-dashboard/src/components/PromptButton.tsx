"use client";
import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

/*
  The house text-prompt for a click that needs one value — the replacement for
  `window.prompt` (the native "127.0.0.1 says…" dialog the app designs out, sibling of
  ConfirmButton). On the first click the trigger swaps IN PLACE to an inline input +
  OK/Cancel; nothing native, no overlay. `onSubmit` fires with the trimmed value (never
  with an empty string).
*/
export function PromptButton({
  onSubmit, placeholder, defaultValue = "", submitLabel = "OK", inputType = "text",
  className = "btn btn-ghost", style, inputStyle, title, children,
}: {
  onSubmit: (value: string) => void;
  placeholder?: string;
  defaultValue?: string;
  submitLabel?: string;
  inputType?: "text" | "number";
  className?: string;
  style?: CSSProperties;
  inputStyle?: CSSProperties;
  title?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(defaultValue);
  if (!open) return (
    <button className={className} style={style} title={title} onClick={() => { setValue(defaultValue); setOpen(true); }}>{children}</button>
  );
  const submit = () => { const v = value.trim(); setOpen(false); if (v) onSubmit(v); };
  return (
    <span className="phd-fade-in" style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", flexWrap: "wrap" }}>
      <input className="input" autoFocus type={inputType} placeholder={placeholder} value={value}
        style={{ fontSize: ".8rem", minWidth: 0, width: 170, ...inputStyle }}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") setOpen(false); }} />
      <button className="btn btn-accent" style={{ padding: ".22rem .55rem", fontSize: ".74rem" }} onClick={submit}>{submitLabel}</button>
      <button className="btn btn-ghost" style={{ padding: ".22rem .45rem", fontSize: ".74rem" }} onClick={() => setOpen(false)}>Cancel</button>
    </span>
  );
}
