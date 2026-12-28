import type { MouseEvent, ReactNode } from "react";
import { keepFocus, takeFocus } from "./ui/keepFocus";

/**
 * One short line beside a field: the words in it are not saved. It is not there while they are typed for the first
 * time. `onDiscard` is for a field that is always open: one with a Cancel button names that button Discard instead.
 */
export function Unsaved({ waiting, kept, onDiscard }: { waiting: boolean; kept: boolean; onDiscard?: () => void }) {
  if (!waiting && kept) return null;
  return (
    <>
      <span className="meta" role="status">Not saved yet.{!kept && " This browser cannot keep your words, so save them before you leave."}</span>
      {onDiscard && <button type="button" className="btn btn-sm" onClick={onDiscard}>Discard</button>}
    </>
  );
}

/** Somebody saved another text after this one was begun. Both are here, and the person chooses. */
export function OtherText({ what, children, onKeep, onUse }: { what: string; children: ReactNode; onKeep: () => void; onUse: () => void }) {
  /** The question goes away with its buttons, so the keyboard goes on to what stands beside it: the field (#card1677). */
  const goes = (on: () => void) => (e: MouseEvent<HTMLButtonElement>) => { keepFocus(e.currentTarget); on(); };
  return (
    <div ref={takeFocus} tabIndex={-1} className="notice stack-sm" role="status">
      <p>Someone changed {what} after you began. Your text is not saved.</p>
      <details><summary className="link">See the other text</summary>{children}</details>
      <div className="cluster">
        <button type="button" className="btn btn-sm" onClick={goes(onKeep)}>Keep my text</button>
        <button type="button" className="btn btn-sm" onClick={goes(onUse)}>Use the other text</button>
      </div>
    </div>
  );
}
