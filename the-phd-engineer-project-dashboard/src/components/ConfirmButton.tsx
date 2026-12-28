"use client";
import { useCallback, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { keepFocus } from "./ui/keepFocus";

/*
  The house confirm for a destructive click — the replacement for `window.confirm`, which
  pops the native "127.0.0.1 says…" dialog the app deliberately designs out (the same house
  rule that gave us Toaster instead of alert).

  On the first click the trigger swaps IN PLACE to a short question with Confirm / Cancel —
  no overlay, no native dialog. Use it anywhere a click needs a "are you sure?".

  >>> The confirm step is the ONE place solid danger appears (`.btn-danger-solid`), and focus
  lands on Cancel: a second Enter must never be what destroys something.

  >>> Answered, the button takes the focus back. It is a new button then, so it does that itself. After a yes it often
  comes switched off, and its row goes away: `keepFocus` waits, or hands on to the row beside it (#card1677). The last row takes
  the whole list along: `orElse` has the focus then (#card1795).
*/
export function ConfirmButton({
  onConfirm, question, confirmLabel = "Yes", className = "btn btn-ghost", style, title, disabled, orElse, children, "aria-label": ariaLabel,
}: {
  onConfirm: () => void;
  question: string;
  confirmLabel?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  disabled?: boolean;
  /** Who has the keyboard when the row goes and nothing is beside it. */
  orElse?: RefObject<HTMLElement | null>;
  "aria-label"?: string;
  children: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  const answered = useRef(false);
  const button = useCallback((el: HTMLButtonElement | null) => { if (el && answered.current) { answered.current = false; keepFocus(el, orElse); } }, [orElse]);
  const answer = (yes: boolean) => { answered.current = true; setArmed(false); if (yes) onConfirm(); };
  if (!armed) return <button ref={button} type="button" className={className} style={style} title={title} disabled={disabled} aria-label={ariaLabel} onClick={() => setArmed(true)}>{children}</button>;
  return (
    <span className="cluster" role="group" aria-label={question} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); answer(false); } }}>
      <span className="meta">{question}</span>
      <button type="button" className="btn btn-sm btn-danger-solid" onClick={() => answer(true)}>{confirmLabel}</button>
      <button type="button" className="btn btn-sm" autoFocus onClick={() => answer(false)}>Cancel</button>
    </span>
  );
}
