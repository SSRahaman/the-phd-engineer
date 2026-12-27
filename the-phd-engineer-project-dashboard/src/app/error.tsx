"use client";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { useAskAgain } from "@/lib/useRefresh";
import { useLive } from "@/lib/useLive";

/**
 * Stands in place of a page that the server could not draw. The menu and the search around it stay.
 *
 * >>> WHY: an open page is read again when its reader comes back and when a lost connection is there again, and the
 * database may still be away then. Next's own error page took the whole window, menu and all, and stayed after
 * everything worked again (#card1370).
 * >>> RULE: not Next's `retry`: it is `router.refresh()` (lib/pageRefresh.ts). By itself this page asks only after a
 * lost connection, once. At every connection it would ask without end while the database is away.
 */
export default function PageError({ error, reset }: { error: { digest?: string }; reset: () => void }) {
  const { busy, onRetry } = useAskAgain(reset);
  useLive({}, (ev) => { if (ev.lost) onRetry(); });
  // Only an error of the server has a digest.
  return (
    <div className="page">
      <LoadFailed what="This page" stale={false} status={500} reason={error.digest ? undefined : "Something in it went wrong."} busy={busy} onRetry={onRetry} />
    </div>
  );
}
