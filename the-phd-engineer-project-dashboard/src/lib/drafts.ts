/*
  Words a person typed that the server does not have yet, kept in this browser (#card1372).

  >>> RULE: this is the one way a draft is kept. A field where a person writes more than a word puts its words
  here with the first key, and they stay until the server has them or the person throws them away. Closing the
  panel, a reload, a lost line and a refused save do not touch them. Nothing here is sent anywhere.

  >>> RULE: a draft belongs to one person and one thing, such as "card/ID/text". Its name holds the person, so
  nobody else who signs in on this computer is shown it. With nobody signed in, nothing is stored.

  Components use it through components/useDraft.ts. How it works and who uses it: docs/drafts.md.
*/

const MARK = "phd:draft:";
/** The request of the Prompt tab had this name, and no date, until 27 Dec 2026. */
const BEFORE = "phd:request:";
/** >>> WHY 30 days: the Bin keeps a deleted thing that long. Until then it can come back, and its words with it. */
export const DRAFT_DAYS = 30;

export interface Kept<T> {
  value: T;
  /** The browser has it as well. False when its storage is full or forbidden: a reload would lose the words. */
  kept: boolean;
  /** They were left alone, or a save was refused: the field says that they are not saved. */
  waiting: boolean;
}
/** What this page holds. `raw` is what the browser stored last for it, `typed` says that it was written on this page. */
interface Held extends Kept<unknown> { raw: string | null; typed: boolean }

const held = new Map<string, Held>();
const watchers = new Set<() => void>();
let ready = false;

const nameOf = (owner: string, thing: string) => `${MARK}${owner}:${thing}`;
const tell = () => { for (const fn of watchers) fn(); };

/** The browser's storage can be full, or forbidden in a private window. Then it throws, and the typing goes on. */
function disk<T>(ask: (storage: Storage) => T, otherwise: T): T {
  try { return ask(localStorage); } catch { return otherwise; }
}
const look = (name: string) => disk((s) => s.getItem(name), null);
const drop = (name: string) => disk((s) => s.removeItem(name), undefined);
const put = (name: string, value: unknown): string | null => {
  const raw = JSON.stringify({ at: Date.now(), value });
  return disk((s) => { s.setItem(name, raw); return raw; }, null);
};
const names = () => disk((s) => Array.from({ length: s.length }, (_, i) => s.key(i) ?? ""), []);

/** What was stored, or null when it cannot be read or is too old. */
function read(raw: string | null): { value: unknown } | null {
  try {
    const stored = JSON.parse(raw ?? "null") as { at?: unknown; value?: unknown } | null;
    return typeof stored?.at === "number" && stored.at > Date.now() - DRAFT_DAYS * 86_400_000 ? { value: stored.value } : null;
  } catch { return null; }
}

/** Once for each page: follow the other tabs, and clear away what nobody can see any more. */
function prepare(): void {
  if (ready) return;
  ready = true;
  // Words that were only found here follow the tab they are typed in. Words typed here stay as they are.
  window.addEventListener("storage", ({ key }) => {
    if (key && held.has(key) && !held.get(key)!.typed) { held.delete(key); tell(); }
  });
  for (const name of names()) {
    const now = MARK + name.slice(BEFORE.length);
    if (name.startsWith(BEFORE) && look(now) === null) {
      const request = disk((s) => JSON.parse(s.getItem(name) ?? "null") as unknown, null);
      if (!request || put(now, request)) drop(name);
    } else if (name.startsWith(MARK) && !read(look(name))) drop(name);
  }
}

/** The unsaved words of this person for this thing. The same object until they change. */
export function draftOf<T>(owner: string, thing: string): Kept<T> | null {
  prepare();
  const name = nameOf(owner, thing);
  if (!held.has(name) && owner) {
    const raw = look(name), stored = read(raw);
    if (stored) held.set(name, { value: stored.value, kept: true, waiting: true, raw, typed: false });
  }
  return (held.get(name) as Kept<T> | undefined) ?? null;
}

/** Keep these words, or forget them with null. Returns whether the browser could keep them. */
export function keepDraft(owner: string, thing: string, value: unknown): boolean {
  prepare();
  const name = nameOf(owner, thing), last = held.get(name), before = last?.raw ?? null;
  let kept = true;
  if (value === null) {
    held.delete(name);
    // Another tab may have written its own words over these. They are not ours to throw away.
    if (before !== null && look(name) === before) drop(name);
  } else {
    const raw = owner ? put(name, value) : null;
    kept = raw !== null;
    if (!kept) window.addEventListener("beforeunload", question);
    held.set(name, { value, kept, waiting: last?.waiting ?? false, raw: raw ?? before, typed: true });
  }
  tell();
  return kept;
}

/** The person left these words unsaved, or the server refused them. */
export function waitDraft(owner: string, thing: string): void {
  const name = nameOf(owner, thing), last = held.get(name);
  if (!last || last.waiting) return;
  held.set(name, { ...last, waiting: true });
  tell();
}

/** Words the browser could not keep are not lost without a question. */
function question(e: BeforeUnloadEvent): void {
  if ([...held.values()].some((d) => !d.kept)) e.preventDefault();
}

/**
 * The server has `sent`, or null when it has only a part of it. What was typed since stays, as `rest` makes of it:
 * it goes on from the text the server has now. `as` is the thing's name from now on, for one that was just made.
 * Returns whether nothing is left.
 */
export function settleDraft<T>(owner: string, thing: string, sent: T | null, rest: (now: T) => T | null, as = thing): boolean {
  const now = draftOf<T>(owner, thing);
  const left = !now || JSON.stringify(now.value) === JSON.stringify(sent) ? null : rest(now.value);
  if (left === null || as !== thing) keepDraft(owner, thing, null);
  if (left !== null) keepDraft(owner, as, left);
  return left === null;
}

/** This thing was deleted here: forget its words, and those of its parts ("card/ID" also has "card/ID/title"). */
export function clearDrafts(owner: string, thing: string): void {
  const whole = nameOf(owner, thing);
  for (const name of new Set([...held.keys(), ...names()])) if (name === whole || name.startsWith(`${whole}/`)) { held.delete(name); drop(name); }
  tell();
}

/** Call `fn` after every change. Returns how to stop. */
export function watchDrafts(fn: () => void): () => void {
  prepare();
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
