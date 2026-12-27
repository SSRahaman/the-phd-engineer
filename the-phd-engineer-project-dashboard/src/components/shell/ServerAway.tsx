"use client";
import { lookAgain } from "@/lib/liveConnection";
import { useServerAway } from "@/lib/useLive";

/**
 * One line at the top of every page while the server cannot be reached.
 *
 * >>> WHY in the shell: Home, Boards and every other page that the server renders make no request of their own that
 * could fail and say so. Without this line they looked current while they were old (#card1370).
 * It goes by itself when the server is back, and the page is read again then (lib/liveConnection.ts).
 */
export function ServerAway() {
  if (!useServerAway()) return null;
  return (
    <div className="page">
      <div className="notice notice-action" role="status">
        <p><strong>The server cannot be reached.</strong> What you see here may be old.</p>
        <button type="button" className="btn btn-sm" onClick={lookAgain}>Try again</button>
      </div>
    </div>
  );
}
