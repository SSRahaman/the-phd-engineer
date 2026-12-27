"use client";
import { useSignInEnded } from "@/lib/useLive";
import { useRuntime } from "../RuntimeProvider";

/**
 * One line at the top of every page when the sign-in has ended: after its days are over, or by hand in another browser.
 *
 * >>> WHY in the shell: a page that is only read makes no request that could be refused. It looked current until the next
 * click (#card1582). When the page finds out: lib/liveConnection.ts.
 */
export function SignedOut() {
  // A dashboard without sign-in refuses a page that came over http from another computer (lib/api.ts). Nothing has ended there.
  const { authRequired } = useRuntime(), ended = useSignInEnded();
  if (!ended || !authRequired) return null;
  return (
    <div className="page">
      <div className="notice notice-action">
        <p role="status"><strong>Your sign-in has ended.</strong> What you see here may be old.</p>
        {/* The server leads from this address to the sign-in and back (proxy.ts). Words that are not saved are kept (docs/drafts.md). */}
        <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>Sign in again</button>
      </div>
    </div>
  );
}
