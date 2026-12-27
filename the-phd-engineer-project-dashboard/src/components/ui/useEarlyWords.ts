"use client";
import { useEffect, type RefObject } from "react";
import { useHydrated } from "./useHydrated";

/**
 * Hands words to React that were typed before React was there.
 * >>> WHY emptied first: React notes what a field holds when it takes it over, and takes a change to the same words for none.
 * The setter of the prototype is the browser's own, which React does not see (it puts one of its own on each field).
 */
export function handOver(field: HTMLInputElement): void {
  const words = field.value;
  if (words === field.defaultValue) return;
  field.value = "";
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, words);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * For a form that the server sends: it is on the screen before the page's script, and on a slow line somebody has filled it in
 * by then. Without this, "Sign in" asked for the words that stood there, and emptied the fields (#card1613).
 *
 * Put `ref={form}` on the form and `disabled={busy || !ready}` on its button.
 * >>> WHY the button waits: Enter sends a form without any script, and the page comes again with empty fields. A form whose
 * button is off sends nothing, and the words stay.
 */
export function useEarlyWords(form: RefObject<HTMLFormElement | null>): boolean {
  useEffect(() => { form.current?.querySelectorAll("input").forEach(handOver); }, [form]);
  return useHydrated();
}
