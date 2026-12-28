/*
  A button that waits for the server keeps the place of the keyboard (#card1677).

  More than a hundred buttons are switched off while their request runs, and the browser then forgets the focus: Enter does
  nothing any more, and a screen reader loses its place. So the shell watches for all of them (`watchFocus`, AppShell.tsx).
  The button gets the focus back when it is switched on again. When it is gone by then, the next control of its row or list
  has it. Where a list goes with its last row, nothing is beside it: the button names who has it then (`orElse`, #card1795).

  >>> RULE: nobody who has moved on is called back. A focus on something else and a press of the mouse both end it.
  >>> RULE: while nothing waits, only the attribute `disabled` is watched. A board with 300 cards changes all the time.
*/

/** >>> WHY `summary`: Chrome gives what is inside a closed list a place on the page and refuses it the focus. The heading comes first. */
export const CONTROL = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex="0"]';
/** Never handed on past these. A dialog gives the focus back to what opened it (useModal.ts), and another panel is another subject. */
export const EDGE = '[role="dialog"], section, main, body';

/** The controls to hand on to, nearest first: what follows in its row, what stands before it, then the rows after and before. */
function beside(el: Element): HTMLElement[] {
  const found: HTMLElement[] = [];
  const add = (part: Element) => { const control = part.matches(CONTROL) ? part : part.querySelector(CONTROL); if (control) found.push(control as HTMLElement); };
  for (let at = el; at.parentElement && !at.matches(EDGE); at = at.parentElement) {
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) add(next);
    for (let before = at.previousElementSibling; before; before = before.previousElementSibling) add(before);
  }
  return found;
}
const canHave = (el: HTMLElement) => el.isConnected && !el.matches(":disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0;
const nobodyHasIt = () => !document.activeElement || document.activeElement === document.body;

/** The `ref` of a control. */
type Named = { readonly current: HTMLElement | null };
/** The control that is owed the focus, what stood beside it while it was there, and who has it when that is gone too. */
let held: { el: HTMLElement; beside: HTMLElement[]; orElse?: Named; page: MutationObserver } | null = null;

function release() {
  held?.page.disconnect();
  held = null;
  document.removeEventListener("focusin", movedOn);
  document.removeEventListener("pointerdown", release, true);
}
function movedOn(e: Event) { if (e.target !== held?.el) release(); }

function hold(el: HTMLElement, orElse?: Named) {
  release();
  held = { el, beside: beside(el), orElse, page: new MutationObserver(settle) };
  held.page.observe(document.body, { subtree: true, childList: true });
  document.addEventListener("focusin", movedOn);
  document.addEventListener("pointerdown", release, true);
}
/** Gives the focus back, or on. It stays held after that: a list is often read again a moment later, without this row. */
function settle() {
  if (!held || !nobodyHasIt()) return;
  const { el, orElse } = held, to = el.isConnected ? [el] : held.beside.concat(orElse?.current ?? []);
  to.find(canHave)?.focus({ preventScroll: true });
  if (!el.isConnected) release();
}

/** Gives `el` the focus, now or as soon as it is switched on. When it goes away, the control beside it has the focus, and `orElse` when nothing is beside it. */
export function keepFocus(el: HTMLElement, orElse?: Named) {
  el.focus({ preventScroll: true });
  hold(el, orElse);
}

/**
 * The `ref` of what comes in the way of the button that was pressed: the question after a refused save. That button stays off
 * until the question is answered, so the question has the keyboard (#card1721). It needs `tabIndex={-1}`.
 *
 * >>> WHY the button itself is asked, and not only `held`: **Save now** in a note is switched off in the same moment as the
 * question comes, before the watch hears of it. The project form asks once for each field: the first question keeps the keyboard.
 */
export function takeFocus(el: HTMLElement | null) {
  if (!el || !(document.activeElement?.matches(":disabled") || (held && nobodyHasIt()))) return;
  el.focus();     // the window goes along: the question stands above a text that can be long
  hold(el);
}

/** Runs once, in the shell. Returns the way to end it. */
export function watchFocus(): () => void {
  const waiting = new MutationObserver(() => {
    // The browser takes the focus away only when it draws the page, so the button that was just switched off still has it.
    const at = document.activeElement;
    if (at?.matches(":disabled")) hold(at as HTMLElement);
    else settle();
  });
  waiting.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
  return () => { waiting.disconnect(); release(); };
}
