/** Shared, client-safe timestamp format — the house style: "11-Jan-2026 12:00 PM". */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtTs(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  let h = d.getHours();
  // >>> House date format (user directive): "12-Jan-2026 12:00 am" — am/pm LOWERCASE, matching
  // the kflow convention this app echoes. Used everywhere dates render (log, board, drive, …).
  const ap = h < 12 ? "am" : "pm";
  h = h % 12 || 12;
  return `${String(d.getDate()).padStart(2, "0")}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, "0")} ${ap}`;
}

/**
 * Human byte size ("1.6 MB"). Lives here (not in a `"use client"` component) so
 * BOTH server components (the /projects list) and client components can call it —
 * a plain function exported from a client module can't be invoked during SSR.
 */
export function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const u = ["KB", "MB", "GB", "TB"]; let n = bytes / 1024, i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** A calendar date the way the UI writes it: "13 Dec 2026". */
export function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Date and time, for a tooltip behind a relative time: "13 Dec 2026, 14:05". */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${fmtDate(iso)}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * "4 min ago" — THE relative-time formatter (the `RelativeTime` component is its only renderer).
 * Past a month it stops being relative and becomes the date, because "47 days ago" makes the
 * reader do the arithmetic the date already did.
 *
 * >>> A time slightly in the FUTURE reads "just now": the clock of the device that wrote it and
 * the clock of the device reading it are never exactly the same, and "in 3 seconds" is noise.
 */
export function fmtRelative(iso: string, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (isNaN(t)) return iso;
  const s = Math.round((now - t) / 1000);
  if (s < 45) return "just now";
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const days = Math.round(h / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return fmtDate(iso);
}

/** "1 card" / "3 cards" — a count with its noun, so a number never stands alone. */
export function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}

/** "3 cards, 1 note and 12 pages". */
export const listed = (words: string[]): string => new Intl.ListFormat("en-GB").format(words);

/**
 * In place of the project's name beside a conversation. It has none, or one that was deleted. These words are true for both,
 * and the list, Home and the conversation itself say the same (#card1720).
 */
export const NO_PROJECT = "Not in Projects";

/**
 * What went wrong, in one line for a page.
 * >>> WHY without folders: the system names the whole path of a file that it could not open, and where a server keeps its files is
 * not the browser's business. The file's own name stays. The server's log has the rest.
 * >>> RULE: a text of our own that names a file puts the path in single quotes, as the system does. Without them a path is known by its
 * slashes alone and ends at the first space, which a folder's name can have. Google writes the place of its key file that way (#card2011).
 * An address stays whole (https://, gs://, the `?host=/…` of a PostgreSQL address), and so do words such as and/or.
 */
export const faultLine = (e: unknown): string => ((e as Error | null)?.message || String(e)).split("\n")[0]
  // The second quote is gone where a long text was cut before it was stored (skills/gc.ts).
  .replace(/'((?:[A-Za-z]:)?[\\/][^']*)('|$)/g, (_, file: string, end: string) => `'${file.split(/[\\/]/).filter(Boolean).pop() ?? ""}${end}`)
  .replace(/(^|[\s("])(?:[A-Za-z]:)?[\\/](?:[^\s\\/'"()]+[\\/]+)+(?=[^\s\\/])/g, "$1").slice(0, 300);

/** What a conversation is called: the name that somebody gave it, else the first thing they asked in it. */
export const sessionTitle = (s: { name?: string | null; title: string | null }): string => s.name || s.title || "Untitled session";
