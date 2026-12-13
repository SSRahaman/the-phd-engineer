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
