"use client";
import { useState } from "react";
import { HelpCircle } from "lucide-react";

/*
  Animated tooltip (user directive: animated tooltips across the app). Wrap any
  element; a calm card pops in on hover/focus. `HelpTip` is the standalone `?`
  variant for explaining a control to a layman. Reduced-motion aware via CSS.
*/

export function Tooltip({ label, children, side = "top" }: { label: string; children: React.ReactNode; side?: "top" | "bottom" }) {
  const [show, setShow] = useState(false);
  return (
    <span style={{ position: "relative", display: "inline-flex" }}
      onMouseEnter={() => setShow(true)} onMouseLeave={() => setShow(false)}
      onFocus={() => setShow(true)} onBlur={() => setShow(false)}>
      {children}
      {show && (
        <span className="phd-tip" role="tooltip" style={{
          position: "absolute", left: "50%", zIndex: 200, whiteSpace: "nowrap",
          [side === "top" ? "bottom" : "top"]: "calc(100% + 6px)",
        } as React.CSSProperties}>{label}</span>
      )}
    </span>
  );
}

export function HelpTip({ label }: { label: string }) {
  return (
    <Tooltip label={label}>
      <HelpCircle size={13} className="muted phd-help" style={{ cursor: "help" }} />
    </Tooltip>
  );
}
