"use client";
import { useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useHydrated } from "./useHydrated";
import { useModal } from "./useModal";

/**
 * A panel that slides in from the side — a card's detail, the navigation on a phone.
 * Modal: traps focus, Esc and a backdrop click close it, focus returns to what opened it.
 * ≤ 640px a right-hand drawer is a full-screen sheet; a left-hand one keeps its width.
 *
 * `title` is the accessible name. `meta` sits beside the close button (a ref, a status).
 * Put `data-autofocus` on the element that should take focus; otherwise the panel itself does.
 */
export function Drawer({ open, onClose, title, meta, children, footer, side = "right" }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  side?: "right" | "left";
}) {
  const hydrated = useHydrated();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const shown = open && hydrated;
  useModal(ref, shown, onClose);
  if (!shown) return null;
  return createPortal(
    <>
      <div className="overlay-backdrop" onClick={onClose} />
      <div ref={ref} className={`drawer${side === "left" ? " drawer-left" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="overlay-header">
          <h2 id={titleId} className="overlay-title truncate">{title}</h2>
          <span className="row">
            {meta}
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={16} /></button>
          </span>
        </header>
        <div className="overlay-body">{children}</div>
        {footer && <footer className="overlay-footer">{footer}</footer>}
      </div>
    </>,
    document.body,
  );
}
