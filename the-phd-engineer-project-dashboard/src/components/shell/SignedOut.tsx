"use client";
import { useSignInEnded } from "@/lib/useLive";
import { useAskFirst } from "@/lib/useRefresh";
import { useRuntime } from "../RuntimeProvider";

/**
 * One line at the top of every page when the sign-in has ended: after its days are over, or by hand in another browser.
 *
 * >>> WHY in the shell: a page that is only read makes no request that could be refused. It looked current until the next
 * click (#card1582). When the page finds out: lib/liveConnection.ts.
 */
export function SignedOut() {
  // A dashboard without sign-in refuses what a page saves that was opened over http on another computer (lib/api.ts). Nothing has ended there.
  const { authRequired } = useRuntime(), ended = useSignInEnded();
  // The server leads from this address to the sign-in and back (proxy.ts). Words that are not saved are kept (docs/drafts.md).
  const { busy, onRetry } = useAskFirst(() => window.location.reload());
  if (!ended || !authRequired) return null;
  return (
    <div className="page shell-line">
      <div className="notice notice-action">
        <p role="status"><strong>Your sign-in has ended.</strong> What you see here may be old.</p>
        <button type="button" className="btn btn-sm" aria-disabled={busy || undefined} onClick={busy ? undefined : onRetry}>Sign in again</button>
      </div>
    </div>
  );
}
