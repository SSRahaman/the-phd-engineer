"use client";
import { useState } from "react";
import { keepFocus } from "./keepFocus";

/**
 * The small field behind the tags of a note or a file. Enter takes the tag, and so does leaving the field: a word that was
 * typed and not confirmed was gone without a word (#card1796).
 * >>> RULE: `onAdd` answers whether it is taken. Until then the word stays in the field, also after a refusal.
 */
export function TagField({ label, onAdd }: { label: string; onAdd: (tag: string) => boolean | Promise<boolean> }) {
  const [tag, setTag] = useState(""), [busy, setBusy] = useState(false);
  async function add() {
    const typed = tag.trim();
    if (!typed || busy) return;
    setBusy(true);
    if (await onAdd(typed)) setTag("");
    setBusy(false);
  }
  return <input className="tag-input" aria-label={label} placeholder="Add tag" value={tag} readOnly={busy} onChange={(e) => setTag(e.target.value)} onBlur={() => void add()}
    onKeyDown={(e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      keepFocus(e.currentTarget);     // with the last tag that fits, the field goes away
      void add();
    }} />;
}
