"use client";
import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

/*
  A button that opens a menu of ACTIONS (move to a lane, sign out). For choosing a VALUE use the
  house `Dropdown` instead.

  >>> WHY the menu is `position: fixed` in a portal: its trigger often sits inside something that
  scrolls or clips (a board lane, a drawer, the icon rail). Placed from the trigger's rectangle on
  <body>, it can never be cut off — so it also closes on scroll and resize rather than drift away
  from its trigger.

  Keyboard: Enter / Space / Down open and focus the first item; Up / Down / Home / End move;
  Esc closes and returns focus to the trigger; Tab closes.
*/

export interface MenuAction {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** Shows a tick — for a menu that also says which option is current ("Move to…"). */
  checked?: boolean;
}

interface Placement { top?: number; bottom?: number; left?: number; right?: number; maxHeight: number }

export function MenuButton({ ref, label, items, children, className = "icon-btn", align = "end", header, showLabel = false }: {
  /** The trigger, for `useFocusBack`. */
  ref?: Ref<HTMLButtonElement>;
  /** Accessible name of the trigger (and its visible text when `showLabel`). */
  label: string;
  items: readonly MenuAction[];
  /** The trigger's content — usually an icon. */
  children?: ReactNode;
  className?: string;
  align?: "start" | "end";
  /** A non-interactive first line (who is signed in). */
  header?: ReactNode;
  showLabel?: boolean;
}) {
  const [at, setAt] = useState<Placement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => trigger.current!, []);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const open = at !== null;

  function place() {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const below = vh - r.bottom - 12, above = r.top - 12;
    // An estimate is enough to choose a side; the menu scrolls inside `maxHeight` if it is wrong.
    const wanted = Math.min(items.length * 40 + (header ? 44 : 12), 320);
    const up = below < wanted && above > below;
    setAt({
      ...(up ? { bottom: vh - r.top + 4 } : { top: r.bottom + 4 }),
      ...(align === "end" ? { right: Math.max(8, vw - r.right) } : { left: Math.max(8, r.left) }),
      maxHeight: Math.max(120, up ? above : below),
    });
  }
  const close = (refocus: boolean) => { setAt(null); if (refocus) trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const away = (e: Event) => {
      const t = e.target as Node | null;
      if (t && (menu.current?.contains(t) || trigger.current?.contains(t))) return;
      setAt(null);
    };
    const gone = () => setAt(null);
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", gone);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", gone);
    };
  }, [open]);

  function onMenuKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(true); return; }
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown" ? (i + 1) % els.length
      : e.key === "ArrowUp" ? (i - 1 + els.length) % els.length
      : e.key === "Home" ? 0
      : e.key === "End" ? els.length - 1
      : -1;
    if (next < 0) return;
    e.preventDefault();
    els[next]?.focus();
  }

  return (
    <>
      <button
        ref={trigger} type="button" className={className}
        aria-label={showLabel ? undefined : label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : place())}
        onKeyDown={(e) => { if (!open && e.key === "ArrowDown") { e.preventDefault(); place(); } }}
      >
        {children}
        {showLabel && <span className="truncate">{label}</span>}
      </button>
      {at && createPortal(
        <div ref={menu} id={menuId} className="menu" role="menu" aria-label={label} style={at} onKeyDown={onMenuKey}>
          {header && <div className="menu-label">{header}</div>}
          {items.map((it) => (
            <button
              key={it.id} type="button" role="menuitem" disabled={it.disabled}
              className={`menu-item${it.danger ? " is-danger" : ""}`} aria-current={it.checked ? "true" : undefined}
              onClick={() => { close(true); it.onSelect(); }}
            >
              {it.icon}
              <span className="grow truncate">{it.label}</span>
              {it.checked && <Check size={14} aria-hidden />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
