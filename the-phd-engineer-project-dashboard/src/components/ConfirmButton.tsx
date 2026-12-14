"use client";
import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

/*
  The house confirm for a destructive click — the replacement for `window.confirm`, which
  pops the native "127.0.0.1 says…" dialog the app deliberately designs out (the same house
  rule that gave us Toaster instead of alert).

  On the first click the trigger swaps IN PLACE to a short question with Confirm / Cancel —
  no overlay, no native dialog. Use it anywhere a click needs a "are you sure?".

  >>> The confirm step is the ONE place solid danger appears (`.btn-danger-solid`), and focus
  lands on Cancel: a second Enter must never be what destroys something.
*/
export function ConfirmButton({
  onConfirm, question, confirmLabel = "Yes", className = "btn btn-ghost", style, title, disabled, children, "aria-label": ariaLabel,
}: {
  onConfirm: () => void;
  question: string;
  confirmLabel?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  disabled?: boolean;
  "aria-label"?: string;
  children: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  if (!armed) return <button type="button" className={className} style={style} title={title} disabled={disabled} aria-label={ariaLabel} onClick={() => setArmed(true)}>{children}</button>;
  return (
    <span className="cluster" role="group" aria-label={question} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); setArmed(false); } }}>
      <span className="meta">{question}</span>
      <button type="button" className="btn btn-sm btn-danger-solid" onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</button>
      <button type="button" className="btn btn-sm" autoFocus onClick={() => setArmed(false)}>Cancel</button>
    </span>
  );
}
