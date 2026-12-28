"use client";
import { useState, type Ref } from "react";
import { keepFocus } from "./keepFocus";

/**
 * Runs `then` at once, or, while a button is pressed, as it is let go.
 * >>> WHY (#card1801): the press on **Done** takes the keyboard from the field first. The new tag can give the row one line more, so the button
 * moved away under the pointer and never got its click. By then the browser has chosen what gets the click, and the click comes after `then`.
 * >>> WHY "mouseup" too: a finger is up before the field loses the keyboard, so "pointerup" has passed.
 */
function afterPress(then: () => void) {
  if (!document.querySelector("button:active")) return then();
  const ends = ["pointerup", "mouseup", "pointercancel"], once = () => { ends.forEach((name) => removeEventListener(name, once, true)); then(); };
  ends.forEach((name) => addEventListener(name, once, true));
}

/**
 * The small field behind the tags of a note or a file. Enter takes the tag, and so does leaving the field: a word that was
 * typed and not confirmed was gone without a word (#card1796).
 * >>> RULE: `onAdd` answers whether it is taken. Until then the word stays in the field, also after a refusal.
 */
export function TagField({ ref, label, onAdd }: { ref?: Ref<HTMLInputElement>; label: string; onAdd: (tag: string) => boolean | Promise<boolean> }) {
  const [tag, setTag] = useState(""), [busy, setBusy] = useState(false);
  async function add() {
    const typed = tag.trim();
    if (!typed || busy) return;
    setBusy(true);
    if (await onAdd(typed)) setTag("");
    setBusy(false);
  }
  return <input ref={ref} className="tag-input" aria-label={label} placeholder="Add tag" value={tag} readOnly={busy} onChange={(e) => setTag(e.target.value)}
    // Another window in front is "blur" too. The field still has the keyboard of this page then, and half a word is no tag.
    onBlur={(e) => { if (document.activeElement !== e.currentTarget) afterPress(() => void add()); }}
    onKeyDown={(e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      keepFocus(e.currentTarget);     // with the last tag that fits, the field goes away. What stands there then is `ref={takeFocus}`
      void add();
    }} />;
}
