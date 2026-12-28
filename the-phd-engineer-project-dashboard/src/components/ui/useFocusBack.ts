import { useCallback, useRef } from "react";
import { keepFocus } from "./keepFocus";

/**
 * The button that opens an editor gets the focus back when the editor closes (#card1373), unless the person went on to
 * another field while the save was under way. It is a new button then, so it takes the focus as it comes on the screen:
 * `[ref of the part they stand in, ref of the button, call this as the editor closes]`.
 *
 * >>> WHY a ref and not `autoFocus`: the button takes the focus once. In Docs it goes away and comes back with each page
 * that is opened later, and would take the focus out of the list (#card1582).
 * >>> RULE: it can also come later than the editor went, as a product that was just added and is not in a list that is searched.
 * Whoever has gone on by then keeps the focus, or it leaves the field they type in (#card1721).
 */
export function useFocusBack<Part extends HTMLElement = HTMLElement>() {
  const section = useRef<Part>(null), owed = useRef(false), from = useRef<Element | null>(null);
  const button = useCallback((el: HTMLButtonElement | null) => {
    if (!el || !owed.current) return;
    owed.current = false;
    const at = document.activeElement;
    if (at && at !== from.current && !at.contains(el)) return;
    el.focus();
    keepFocus(el);      // its row may go a moment later: an SOP step that Claude deleted while its editor was open (#card1721)
  }, []);
  const closing = () => { const at = from.current = document.activeElement, here = section.current; owed.current = !at || !here || at.contains(here) || here.contains(at); };
  return [section, button, closing] as const;
}
