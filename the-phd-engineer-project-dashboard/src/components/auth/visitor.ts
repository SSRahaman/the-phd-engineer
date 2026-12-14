import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, principalForSession } from "@/lib/auth/authenticate";
import { safeNext } from "@/lib/auth/http";
import { SIGN_IN_MESSAGE } from "@/lib/auth/signIn";

/*
  What /login and /setup need to know about the visitor, read on the server.
*/

/**
 * Is this browser already signed in?
 * >>> WHY not `currentUser()`: /login and /setup are PUBLIC paths, so the proxy lets them through
 * without authenticating and attaches no principal — `currentUser()` is always null there. This
 * asks the same question the proxy would, from the session cookie.
 */
export async function alreadySignedIn(): Promise<boolean> {
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  return Boolean(cookie && (await principalForSession(cookie)));
}

/** One value of a query parameter (a repeated parameter counts once). */
export function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Where to go after sign-in — a path on this site, or "/".
 * >>> The password route answers `{ ok }` and leaves the navigation to the page, so the page must
 * not trust `?next=` as typed: it goes through the server's own `safeNext` here, before it is
 * handed to the browser.
 */
export function nextPath(v: string | string[] | undefined): string {
  return safeNext(one(v));
}

/** `?error=<code>` from a provider callback, as the sentence the server wrote for it. */
export function errorSentence(v: string | string[] | undefined): string | null {
  const code = one(v);
  if (!code) return null;
  return Object.hasOwn(SIGN_IN_MESSAGE, code) ? SIGN_IN_MESSAGE[code] : "The sign-in did not complete. Try again.";
}
