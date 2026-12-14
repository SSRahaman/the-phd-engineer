"use client";
import type { ReactNode } from "react";
import { Tooltip } from "../Tooltip";

/**
 * An icon-only button in a toolbar (the editors): named for a screen reader, the same name in a
 * tooltip, and `aria-pressed` when it is a toggle that is on.
 *
 * >>> `onMouseDown` is cancelled so a click does not take the focus (and the selection) out of
 * the text being edited — the command would otherwise run on nothing.
 */
export function ToolButton({ label, onClick, pressed, disabled, danger, children }: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label}>
      <button type="button" className={`icon-btn icon-btn-sm${danger ? " is-danger" : ""}`} aria-label={label} aria-pressed={pressed}
        disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
        {children}
      </button>
    </Tooltip>
  );
}
