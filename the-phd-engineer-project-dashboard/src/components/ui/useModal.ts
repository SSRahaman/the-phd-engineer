"use client";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { keepFocus } from "./keepFocus";

/*
  What makes an overlay MODAL — shared by Dialog and Drawer so the two cannot drift:
  focus moves in, Tab stays in, Esc closes, the page behind stops scrolling, and focus goes back
  to whatever opened it. When that goes away with its row, as after a deletion, the row beside it has the focus.

  >>> Overlays stack (a dialog over a drawer). Only the TOPMOST one answers Esc and Tab; the page
  scroll is released when the last one closes.

  >>> Esc inside a textarea or a rich-text editor first LEAVES the field; a second Esc closes.
  Esc is also how an editor dismisses its own popups, and closing the whole panel on that
  keystroke would throw away what the person was typing.
*/

const stack: symbol[] = [];

const FOCUSABLE = [
  "a[href]", "button:not([disabled])", "input:not([disabled]):not([type='hidden'])", "select:not([disabled])",
  "textarea:not([disabled])", "[contenteditable='true']", "[tabindex]:not([tabindex='-1'])",
].join(",");

const isLongText = (el: Element | null) => !!el && (el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);

export function useModal(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  // >>> WHY in a layout effect: what is inside runs its effects first and may move the focus, as a page does
  // that starts at a heading. The opener would then be something that is gone when the overlay closes.
  const openedBy = useRef<Element | null>(null);
  useLayoutEffect(() => { if (open) openedBy.current = document.activeElement; }, [open]);

  useEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const id = Symbol("modal");
    stack.push(id);
    // One overlay can open another as it closes: Search in the phone menu. The button pressed is gone by then, and
    // the menu has just given the focus back to what opened it.
    const from = openedBy.current === document.body ? document.activeElement : openedBy.current;
    const opener = from instanceof HTMLElement ? from : null;
    (node.querySelector<HTMLElement>("[data-autofocus]") ?? node).focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      const active = document.activeElement;
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;                 // a menu or an editor inside already used it
        e.preventDefault();
        if (node.contains(active) && isLongText(active)) node.focus({ preventScroll: true });
        else close.current();
        return;
      }
      if (e.key !== "Tab") return;
      // >>> `tabindex="-1"` means "focusable by script, NOT a Tab stop" (the options of a listbox, the
      // unselected tabs of a tab row). Counting one as the last Tab stop would mean the real last
      // stop is never recognised, and Tab would walk out of the overlay into the page behind it.
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getAttribute("tabindex") !== "-1" && el.getClientRects().length > 0);
      if (items.length === 0) { e.preventDefault(); node.focus({ preventScroll: true }); return; }
      const first = items[0], last = items[items.length - 1];
      const outside = !node.contains(active);
      if (e.shiftKey && (outside || active === first || active === node)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (outside || active === last)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);

    // Lock the page behind the first overlay; pad by the scrollbar's width so nothing shifts.
    const body = document.body;
    if (stack.length === 1) {
      const gap = window.innerWidth - document.documentElement.clientWidth;
      body.style.overflow = "hidden";
      if (gap > 0) body.style.paddingRight = `${gap}px`;
    }

    return () => {
      document.removeEventListener("keydown", onKey);
      const at = stack.indexOf(id);
      if (at >= 0) stack.splice(at, 1);
      if (stack.length === 0) { body.style.overflow = ""; body.style.paddingRight = ""; }
      if (opener?.isConnected) keepFocus(opener);
    };
  }, [open, ref]);
}
