"use client";
import { useTransition } from "react";
import { useRefresh } from "@/lib/useRefresh";
import { LoadFailed } from "./LoadFailed";

/** `LoadFailed` for a part that a page of the server could not read, while the rest of the page is there. "Try again" reads the page again. */
export function PartFailed({ what }: { what: string }) {
  const refresh = useRefresh();
  const [busy, start] = useTransition();
  return <LoadFailed what={what} line stale={false} status={500} busy={busy} onRetry={() => start(refresh)} />;
}
