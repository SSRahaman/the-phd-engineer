"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { draftOf, keepDraft, settleDraft, waitDraft, watchDrafts } from "@/lib/drafts";
import { useRuntime } from "./RuntimeProvider";

/** Whose words these are. "" on a server with sign-in while nobody is signed in: then nothing is stored. */
export function useDraftOwner(): string {
  const { user, authRequired } = useRuntime();
  return user?.id ?? (authRequired ? "" : "local");
}

const none = () => null;

/**
 * The words a person typed for one thing ("card/ID/note") that the server does not have yet (lib/drafts.ts).
 *
 * >>> RULE: give them to `set` with every key, and `null` when nothing is left to save. After a save call `saved`
 * with the words that were SENT: what was typed since stays. After a refusal call `wait`.
 * `Unsaved` says what the person has to know about them.
 */
export function useDraft<T>(thing: string) {
  const owner = useDraftOwner();
  const draft = useSyncExternalStore(watchDrafts, () => draftOf<T>(owner, thing), none);
  // The field is closed: when it opens again it says that these words are not saved.
  useEffect(() => () => waitDraft(owner, thing), [owner, thing]);
  return {
    /** The words, or null when there are none. */
    now: draft ? draft.value : null,
    /** The person left them, or the server refused them. Not while they are typed for the first time. */
    waiting: !!draft?.waiting,
    /** False when this browser cannot keep them. */
    kept: draft?.kept ?? true,
    /** The words as they are at this moment, for a handler that has waited for an answer. */
    read: () => draftOf<T>(owner, thing)?.value ?? null,
    set: (words: T | null) => { keepDraft(owner, thing, words); },
    /** The server has `sent`. Returns whether nothing was typed since (`settleDraft`). */
    saved: (sent: T | null, rest: (now: T) => T | null, as?: string) => settleDraft(owner, thing, sent, rest, as),
    wait: () => waitDraft(owner, thing),
  };
}

/** What a person made of something, and what it was when they began. */
export interface Edit<V> {
  value: V; was: V;
  /** What a page or note that does not exist yet will be called. Every save of it says the same, so a second one makes no second page. */
  id: string;
}
/** >>> WHY not `crypto.randomUUID`: a browser has it on https and localhost only, and a Mac mini is opened by its address at home. */
const newId = () => `new-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, "0")).join("")}`;
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * An edit of something that exists. `there` is what the server has, and `known` says that it is the newest.
 *
 * >>> RULE: an edit remembers what it began with (`was`), and the save sends that along. When the server has
 * something else by then, it refuses, `changed` is true, and the person chooses (`OtherText`). Neither
 * text is lost without a word.
 *
 * >>> RULE: use it in a component that belongs to one thing, with a `key` for it. A picture that is uploaded late
 * writes through this hook, and it would land in the next thing that is shown in the same place.
 */
export function useEdit<V>(thing: string, there: V, known = true, same: (a: V, b: V) => boolean = equal) {
  const draft = useDraft<Edit<V>>(thing);
  const { now, set } = draft;
  // The server has these words already: the answer to a save was lost, or somebody typed the same.
  const settled = !!now && known && same(now.value, there);
  useEffect(() => { if (settled) set(null); });
  const words = settled ? null : now;
  // A picture that is uploaded late calls the `type` of an earlier render. By then the words can have been saved,
  // or have another name because the note was created.
  const newest = useRef({ draft, there });
  useEffect(() => { newest.current = { draft, there }; });
  /** The person typed back to what it was. That is no edit, unless other words are on their way to the server. */
  const back = useRef(false);
  return {
    waiting: !!words && draft.waiting,
    kept: !words || draft.kept,
    read: draft.read,
    wait: draft.wait,
    now: words,
    value: words ? words.value : there,
    /** Somebody changed it after these words were begun. */
    changed: !!words && known && !same(words.was, there),
    /** The words now, or a step from the newest ones: `(now) => ({ ...now, title })`. */
    type: (next: V | ((now: V) => V)) => {
      const at = newest.current, begun = at.draft.read(), was = begun ? begun.was : at.there;
      const value = typeof next === "function" ? (next as (now: V) => V)(begun ? begun.value : was) : next;
      back.current = same(value, was);
      at.draft.set(back.current ? null : { value, was, id: begun?.id ?? newId() });
    },
    discard: () => { back.current = false; set(null); },
    /** Go on with these words, over what is there now. */
    keep: () => { if (words) set({ ...words, was: there }); },
    /**
     * The server has `sent` (null: a part of it) and answered with `answer`. Returns whether nothing was typed since.
     * >>> RULE: `there` is the answer from the same step on. While it is the older text, what was typed since looks like
     * a conflict, and the person is asked about a change that nobody made.
     */
    saved: (sent: Edit<V> | null, answer: V, as?: string) => {
      // >>> WHY: a letter was typed, its save began, and the letter was taken away again. Nothing is kept then, but the
      // server has the letter now, and it came back on the screen.
      if (sent && back.current && !draft.read()) draft.set({ ...sent, value: sent.was });
      // >>> RULE: once. The answer to the next save put the letter back, and the two texts were saved in turn for ever.
      back.current = false;
      return draft.saved(sent, (since) => ({ ...since, was: answer }), as);
    },
  };
}

/**
 * Add a new thing (a card, a memory entry, a step) from a field that is used for the next one too. `form` is around
 * the field, and `send` returns whether the server has it.
 *
 * >>> RULE: the next words can be typed while the last ones are on their way. Those are marked, so they are typed
 * over. After a refusal they are back, in front of what was typed over them, so neither is lost.
 *
 * `next` takes out of the words typed meanwhile what belonged to the last ones, such as their folder.
 */
export async function addWords<T extends { text: string }>(words: ReturnType<typeof useDraft<T>>, form: HTMLElement | null, send: (sent: T) => Promise<boolean>, next: (since: T, sent: T) => T = (since) => since): Promise<void> {
  const sent = words.read(), field = form?.querySelector<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([type=file])");
  if (!sent?.text.trim()) return;
  field?.focus();
  field?.select();
  if (await send(sent)) { words.saved(sent, (since) => (since.text === sent.text ? null : next(since, sent))); return; }
  const since = words.read();
  if (!since?.text) words.set({ ...sent, ...since, text: sent.text });     // the field was emptied for the next one
  else if (!since.text.startsWith(sent.text)) words.set({ ...since, text: `${sent.text}${field instanceof HTMLTextAreaElement ? "\n\n" : " "}${since.text}` });
  else if (field && document.activeElement === field) field.setSelectionRange(field.value.length, field.value.length);
  words.wait();
}
