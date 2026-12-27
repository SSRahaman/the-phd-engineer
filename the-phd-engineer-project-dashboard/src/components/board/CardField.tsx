"use client";
import { useRef, type ComponentProps } from "react";
import { Unsaved } from "../Unsaved";
import { useEdit } from "../useDraft";
import { Field } from "../ui/Field";

/**
 * A one-line field of a card. It is saved when the person leaves it or presses Enter.
 *
 * >>> RULE: only what was typed is saved (#card1372). Leaving a field nobody had typed in wrote its old value
 * over a change Claude had made meanwhile.
 * >>> RULE: words the server refused stay in the field. They were wiped, and "Try again" had nothing to try with.
 * >>> RULE: from then on the person decides with Save and Discard. Going through the field to reach them is not a save,
 * and neither is a press on Discard. Typing in the field, or Enter, is one again.
 */
export function CardField({ label, thing, there, save, ...attributes }: {
  label: string;
  /** The name its words are kept under: "card/ID/title". */
  thing: string;
  /** What the card has. */
  there: string;
  /** Saves `value`, begun when the card had `was`. Resolves to what the card has now, or null when it was refused. */
  save: (value: string, was: string) => Promise<string | null>;
} & Pick<ComponentProps<"input">, "maxLength" | "placeholder" | "autoCapitalize">) {
  const edit = useEdit(thing, there);
  const input = useRef<HTMLInputElement>(null), saving = useRef(false), typed = useRef(false);

  async function commit() {
    const sent = edit.read();
    if (!sent || saving.current) return;
    saving.current = true; typed.current = false;
    const answer = await save(sent.value, sent.was);
    saving.current = false;
    if (answer === null) edit.wait();
    // Typed on while the answer was on its way, and left since: that is saved as well.
    else if (!edit.saved(sent, answer) && document.activeElement !== input.current) void commit();
  }

  return (
    <div className="stack-sm">
      <Field label={label}>
        <input ref={input} className="input" value={edit.value} {...attributes}
          onChange={(e) => { typed.current = true; edit.type(e.target.value); }} onBlur={() => { if (typed.current && !edit.changed) void commit(); }}
          onKeyDown={(e) => { if (e.key === "Enter") { typed.current = true; e.currentTarget.blur(); } }} />
      </Field>
      {edit.changed ? (
        <div className="cluster">
          <span className="meta" role="status">{there ? `Someone changed it to “${there}” after you began.` : "Someone emptied it after you began."}</span>
          <button type="button" className="btn btn-sm" onClick={() => { edit.keep(); void commit(); }}>Save mine</button>
          <button type="button" className="btn btn-sm" onClick={edit.discard}>Use the other</button>
        </div>
      ) : (edit.waiting || !edit.kept) && (
        <div className="cluster">
          <Unsaved waiting={edit.waiting} kept={edit.kept} />
          <button type="button" className="btn btn-sm" onClick={() => void commit()}>Save</button>
          <button type="button" className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={edit.discard}>Discard</button>
        </div>
      )}
    </div>
  );
}
