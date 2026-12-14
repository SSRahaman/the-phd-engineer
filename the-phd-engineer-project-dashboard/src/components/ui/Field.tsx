import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";

/**
 * A labelled control: label above, then the control, then a hint OR an error.
 *
 * The label is wired to the control for you. When `children` is ONE element it receives `id`,
 * `aria-labelledby`, `aria-describedby` and `aria-invalid` — a native input uses them as they are,
 * and the house `Dropdown` / `MultiSelect` pass them to their trigger.
 *
 * >>> WHY not a wrapping <label>: a click anywhere inside a <label> is forwarded to its control.
 * Wrapped around a Dropdown that means choosing an option re-opens the menu.
 *
 * `hint` only when a consequence is not obvious; `error` says what happened and what to do next.
 */
export function Field({ label, hint, error, children }: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const noteId = `${id}-note`;
  const note = error || hint;
  let control = children;
  let controlId: string | undefined;
  if (isValidElement(children)) {
    const el = children as ReactElement<Record<string, unknown>>;
    controlId = typeof el.props.id === "string" ? el.props.id : id;
    control = cloneElement(el, {
      id: controlId,
      "aria-labelledby": el.props["aria-labelledby"] ?? labelId,
      "aria-describedby": note ? noteId : el.props["aria-describedby"],
      "aria-invalid": error ? true : el.props["aria-invalid"],
    });
  }
  return (
    <div className="field">
      <label id={labelId} htmlFor={controlId} className="label">{label}</label>
      {control}
      {error ? <p id={noteId} className="error-text" role="alert">{error}</p> : hint ? <p id={noteId} className="hint">{hint}</p> : null}
    </div>
  );
}
