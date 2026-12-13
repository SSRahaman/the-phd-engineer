"use client";
import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

/*
  The house confirm for a destructive click — the replacement for `window.confirm`, which
  pops the native "127.0.0.1 says…" dialog the app deliberately designs out (the same house
  rule that gave us Toaster instead of alert, and the RichEditor Reopen panel instead of
  window.prompt).

  On the first click the trigger swaps IN PLACE to a short question with Confirm / Cancel —
  no overlay, no native dialog. Use it anywhere a click needs a "are you sure?".
*/
export function ConfirmButton({
  onConfirm, question, confirmLabel = "Yes", className = "btn btn-ghost", style, title, children,
}: {
  onConfirm: () => void;
  question: string;
  confirmLabel?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  children: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  if (!armed) return <button className={className} style={style} title={title} onClick={() => setArmed(true)}>{children}</button>;
  return (
    <span className="phd-fade-in" style={{ display: "inline-flex", alignItems: "center", gap: ".4rem" }}>
      <span className="muted" style={{ fontSize: ".74rem" }}>{question}</span>
      <button className="btn btn-accent" style={{ padding: ".25rem .6rem", fontSize: ".76rem" }} onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</button>
      <button className="btn btn-ghost" style={{ padding: ".25rem .5rem", fontSize: ".76rem" }} onClick={() => setArmed(false)}>Cancel</button>
    </span>
  );
}
