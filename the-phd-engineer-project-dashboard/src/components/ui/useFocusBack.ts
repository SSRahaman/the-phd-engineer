import { useCallback, useRef } from "react";

/**
 * The button that opens an editor gets the focus back when the editor closes (#card1373), unless the person went on to
 * another field while the save was under way. It is a new button then, so it takes the focus as it comes on the screen:
 * `[ref of the part they stand in, ref of the button, call this as the editor closes]`.
 *
 * >>> WHY a ref and not `autoFocus`: the button takes the focus once. In Docs it goes away and comes back with each page
 * that is opened later, and would take the focus out of the list (#card1582).
 */
export function useFocusBack<Part extends HTMLElement = HTMLElement>() {
  const section = useRef<Part>(null), owed = useRef(false);
  const button = useCallback((el: HTMLButtonElement | null) => {
    if (!el || !owed.current) return;
    owed.current = false;
    el.focus();
  }, []);
  const closing = () => { const at = document.activeElement, here = section.current; owed.current = !at || !here || at.contains(here) || here.contains(at); };
  return [section, button, closing] as const;
}
