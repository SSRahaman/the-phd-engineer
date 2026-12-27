import { EmptyState } from "./EmptyState";
import type { Failed } from "./useFetched";

// The words of `failure()` in components/board/api.ts, without "try again": the button beside them says it.
export const why = (status: number): string =>
  status === 0 ? "The server could not be reached. Check the connection."
    : status === 401 ? "Your sign-in has ended. Sign in again."
      : status === 403 ? "You do not have permission for this."
        : "The server answered with an error.";

/**
 * What stands on the screen when a request that reads did not work: what could not be loaded, why, and the
 * button beside it. `what` names it with its article: "The memory". `<LoadFailed what="The notes" {...failed} />`
 * with `failed` from `useFetched`.
 *
 * >>> RULE: "Nothing here yet" stands only where an answer said so (#card1370). Someone who reads it after a
 * request that failed believes that the work is gone.
 */
export function LoadFailed({ what, line, silent, stale, status, busy, onRetry, reason = why(status) }: Failed & {
  what: string;
  /** When `status` does not say why. */
  reason?: string;
  /** One line inside a panel, for a part of the page. Without it: a panel in place of the list. */
  line?: boolean;
  /** The caller reads it out itself, in a region that was on the page before. Here as well, it would be heard twice. */
  silent?: boolean;
}) {
  // Not `disabled` while it is asked again: a button that is loses the keyboard's place on the page.
  // A press then does nothing: a second request would throw away the one that is on its way.
  const again = <button type="button" className={line || stale ? "btn btn-sm" : "btn"} aria-disabled={busy || undefined} onClick={busy ? undefined : onRetry}>{busy ? "Trying again" : "Try again"}</button>;
  if (stale) {
    // Trying again does not help a person whose sign-in has ended. Everyone else needs to know how old this is.
    const next = status === 401 || status === 403 ? why(status) : "You see what was loaded before.";
    return <div className="notice notice-action" role="status"><p>{what} could not be read again. {next}</p>{again}</div>;
  }
  if (line) return <div className="notice notice-action" role={silent ? undefined : "status"}><p>{what} could not be loaded. {reason}</p>{again}</div>;
  return <div className="panel" role="status"><EmptyState title={`${what} could not be loaded.`} body={reason} action={again} /></div>;
}
