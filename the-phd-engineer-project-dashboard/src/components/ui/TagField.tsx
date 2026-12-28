"use client";
import { useState, type Ref } from "react";
import { keepFocus } from "./keepFocus";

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
    onBlur={(e) => { if (document.activeElement !== e.currentTarget) void add(); }}
    onKeyDown={(e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      keepFocus(e.currentTarget);     // with the last tag that fits, the field goes away. What stands there then is `ref={takeFocus}`
      void add();
    }} />;
}
