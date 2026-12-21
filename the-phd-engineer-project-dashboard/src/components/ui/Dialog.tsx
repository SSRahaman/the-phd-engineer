"use client";
import { useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useHydrated } from "./useHydrated";
import { useModal } from "./useModal";

/**
 * A centred modal for one decision or one short form. ≤ 640px it is a full-screen sheet.
 * Traps focus, Esc and a backdrop click close it, focus returns to what opened it.
 * `footer` holds the actions — primary first (bottom-left), per the form rule.
 */
export function Dialog({ open, onClose, title, children, footer, wide = false, fullScreen = false }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  fullScreen?: boolean;
}) {
  const hydrated = useHydrated();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const shown = open && hydrated;
  useModal(ref, shown, onClose);
  if (!shown) return null;
  return createPortal(
    // Only a press that STARTS on the backdrop closes: a drag that began inside a field and ended
    // outside it (selecting text) must not.
    <div className={fullScreen ? "dialog-backdrop reader-backdrop" : "dialog-backdrop"} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={`dialog${wide ? " dialog-wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="overlay-header">
          <h2 id={titleId} className="overlay-title truncate">{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="overlay-body">{children}</div>
        {footer && <footer className="overlay-footer">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
