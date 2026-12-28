import { toast } from "../Toaster";

/** The field of an event, when it has a limit and takes words. `room`: how many characters still fit in place of what is selected. */
function limited(e: Event): { field: HTMLInputElement; takes: string; room: number } | null {
  const field = e.target as HTMLInputElement;
  if (e.defaultPrevented || field.readOnly || typeof field.value !== "string" || !field.maxLength || field.maxLength < 0) return null;
  const stays = field.value.length - ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
  return { field, takes: `${field.maxLength.toLocaleString("en")} characters`, room: field.maxLength - stays };
}

/**
 * A field with `maxLength` takes the beginning of a longer text that is pasted, and no letter more once it is full. The browser says nothing
 * of either: half a sentence was saved as a title (#card1796). The shell listens for all fields (AppShell.tsx). Returns the way to end it.
 */
export function watchLimits(): () => void {
  let full: EventTarget | null = null;
  const pasted = (e: ClipboardEvent) => {
    const at = limited(e);
    if (!at) return;
    const missing = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n").trimEnd().length - at.room;
    if (missing > 0) toast(`What you pasted is too long for this field, which takes ${at.takes}. The last ${missing === 1 ? "one is" : `${missing.toLocaleString("en")} are`} not in it.`, "warning");
  };
  // >>> RULE: once, until there is room again (#card1801). Somebody who types on without looking would get a message for each key.
  const typed = (e: InputEvent) => {
    const at = limited(e);
    if (!at || at.room > 0) { if (full === e.target) full = null; return; }
    // Enter puts a line into a long text only. In a field of one line it sends the form.
    const writes = at.field.type === "textarea" ? /^insert(Text|LineBreak|CompositionText)$/ : /^insert(Text|CompositionText)$/;
    if (full === at.field || !writes.test(e.inputType)) return;
    full = at.field;
    toast(`This field is full. It takes ${at.takes}.`, "warning");
  };
  document.addEventListener("paste", pasted);
  document.addEventListener("beforeinput", typed);
  return () => { document.removeEventListener("paste", pasted); document.removeEventListener("beforeinput", typed); };
}
