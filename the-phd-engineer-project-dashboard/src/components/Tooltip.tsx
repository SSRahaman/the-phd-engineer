"use client";
import { useState, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CircleHelp } from "lucide-react";

/*
  A tooltip: the NAME of an icon-only control, shown on hover and on keyboard focus.

  >>> RULE: a tooltip never carries meaning on its own. A phone has no hover, so anything a person
  must know is on the page; the control itself carries the same words in `aria-label`.

  >>> WHY it is `position: fixed` in a portal: its anchor is often inside something that clips
  (the icon rail, a board lane, a scrolling drawer). Placed from the anchor's rectangle on <body>
  it cannot be cut off.
*/

type Side = "top" | "bottom" | "right";
interface Spot { left: number; top: number; transform: string }

function spotFor(r: DOMRect, side: Side, label: string): Spot {
  if (side === "right") return { left: r.right + 8, top: r.top + r.height / 2, transform: "translateY(-50%)" };
  // Keep a centred tip on screen. Its width is estimated from the text — close enough to clamp by.
  const half = Math.min(260, label.length * 6.6 + 16) / 2;
  const left = Math.min(Math.max(r.left + r.width / 2, half + 6), window.innerWidth - half - 6);
  return side === "top"
    ? { left, top: r.top - 6, transform: "translate(-50%, -100%)" }
    : { left, top: r.bottom + 6, transform: "translateX(-50%)" };
}

export function Tooltip({ label, children, side = "top", className }: {
  label: string;
  children: ReactNode;
  side?: Side;
  /** Extra class on the tip itself — e.g. `rail-tip`, which only shows while the sidebar is a rail. */
  className?: string;
}) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const show = (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => setSpot(spotFor(e.currentTarget.getBoundingClientRect(), side, label));
  const hide = () => setSpot(null);
  return (
    <span className="tip-anchor" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onKeyDown={(e) => { if (e.key === "Escape") hide(); }}>
      {children}
      {spot && createPortal(<span className={`tip${className ? ` ${className}` : ""}`} role="tooltip" style={spot}>{label}</span>, document.body)}
    </span>
  );
}

/** A small "?" that explains a control. Use sparingly: only when a consequence is not obvious. */
export function HelpTip({ label }: { label: string }) {
  return (
    <Tooltip label={label}>
      <span className="phd-help muted" tabIndex={0} role="img" aria-label={label}><CircleHelp size={14} aria-hidden /></span>
    </Tooltip>
  );
}
