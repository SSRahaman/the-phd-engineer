"use client";
import { useTransition } from "react";
import { anybodyThere, noAnswer } from "@/lib/liveConnection";
import { useRefresh } from "@/lib/useRefresh";
import { LoadFailed } from "./LoadFailed";

/**
 * `LoadFailed` for a part that a page of the server could not read, while the rest of the page is there. "Try again" reads the page again.
 * >>> RULE: it asks first whether anybody is there. When nobody answers, Next loads the whole page in its place, and
 * the browser shows its error page. So the server is looked for, and ui/LiveRefresh.tsx reads the page when it is back.
 */
export function PartFailed({ what }: { what: string }) {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  const again = async () => { if (await anybodyThere()) start(refresh); else noAnswer(); };
  return <LoadFailed what={what} line stale={false} status={500} busy={busy} onRetry={() => start(again)} />;
}
