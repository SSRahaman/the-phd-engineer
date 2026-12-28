import { toast } from "../Toaster";

/**
 * A field with `maxLength` takes the beginning of a longer text that is pasted, and the browser says nothing of the rest: half a
 * sentence was saved as a title (#card1796). The shell listens for all fields (AppShell.tsx). Returns the way to end it.
 */
export function watchPaste(): () => void {
  const pasted = (e: ClipboardEvent) => {
    const field = e.target as Partial<HTMLInputElement>;
    if (e.defaultPrevented || field.readOnly || typeof field.value !== "string" || !field.maxLength || field.maxLength < 0) return;
    const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n").trimEnd();
    const stays = field.value.length - ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0)), missing = stays + text.length - field.maxLength;
    if (missing > 0) toast(`What you pasted is too long for this field, which takes ${field.maxLength.toLocaleString("en")} characters. The last ${missing === 1 ? "one is" : `${missing.toLocaleString("en")} are`} not in it.`, "warning");
  };
  document.addEventListener("paste", pasted);
  return () => document.removeEventListener("paste", pasted);
}
