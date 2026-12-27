"use client";
import { lookAgain } from "@/lib/liveConnection";
import { useLiveStatus, useServerAway } from "@/lib/useLive";

/**
 * One line at the top of every page while the server cannot be reached.
 *
 * >>> WHY in the shell: Home, Boards and every other page that the server renders make no request of their own that
 * could fail and say so. Without this line they looked current while they were old (#card1370).
 * It goes by itself when the server is back, and the page is read again then (lib/liveConnection.ts).
 */
export function ServerAway() {
  // A line that hangs can take a minute to fail. The button says that it is looking, and a press begins anew.
  const looking = useLiveStatus() === "connecting";
  if (!useServerAway()) return null;
  return (
    <div className="page shell-line">
      <div className="notice notice-action">
        {/* Only the sentence is read out: the button changes at each look, also at those nobody asked for. */}
        <p role="status"><strong>The server cannot be reached.</strong> What you see here may be old.</p>
        <button type="button" className="btn btn-sm" onClick={lookAgain}>{looking ? "Trying again" : "Try again"}</button>
      </div>
    </div>
  );
}
