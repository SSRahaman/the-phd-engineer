/**
 * "Signing in here signed you out of N other browsers" — carried on the address the sign-in lands
 * on, shown once by the page (components/Toaster.tsx), then taken off the address.
 *
 * >>> WHY on the address: both ways in end with a full navigation (the password form assigns
 * `location`; a provider's callback is a redirect), and the house rule is that every cookie is
 * HttpOnly, so a cookie could not be read by the page. The number is not a secret and changes
 * nothing: a hand-made `?signed_out=9` only shows a wrong toast to the person who made it.
 * >>> Pure (no Node, no React): the callback route and the browser both use it.
 */

export const ENDED_PARAM = "signed_out";

/** `path` (already a safe path on this site, from `safeNext`) with the notice added; unchanged for 0. */
export function withEndedNotice(path: string, ended: number): string {
  if (!Number.isInteger(ended) || ended <= 0) return path;
  const u = new URL(path, "https://here.invalid");
  u.searchParams.set(ENDED_PARAM, String(Math.min(ended, 9999)));
  return u.pathname + u.search + u.hash;
}

/** The count in an address's query (`location.search`), or null when there is none or it is not a count. */
export function readEndedNotice(search: string): number | null {
  const raw = new URLSearchParams(search).get(ENDED_PARAM);
  if (!raw || !/^\d{1,4}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? n : null;
}

/** The address without the notice — what the page puts back with `history.replaceState`. */
export function withoutEndedNotice(href: string): string {
  const u = new URL(href);
  u.searchParams.delete(ENDED_PARAM);
  return u.pathname + u.search + u.hash;
}

export function endedNoticeText(n: number): string {
  const browsers = n === 1 ? "1 other browser" : `${n} other browsers`;
  return `Signed in. You were signed out of ${browsers}, because this workspace limits how many browsers one person can be signed in on at once.`;
}
