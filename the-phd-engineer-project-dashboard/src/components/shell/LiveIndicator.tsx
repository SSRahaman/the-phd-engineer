"use client";
import { useState } from "react";
import { useLiveStatus } from "@/lib/useLive";
import { useRuntime } from "../RuntimeProvider";
import { StatusDot, type DotTone } from "../ui/StatusDot";

/**
 * Is this page receiving changes as they happen? A dot WITH its word.
 *
 * >>> Nothing at all while live updates are off: no word here would be true of a page that is not
 * meant to be connected.
 * >>> "Reconnecting" is only said after the feed HAS been live: on first load the status passes
 * through "off" and "connecting" within a moment, and calling that a reconnect (or "offline")
 * would flash a warning at every page load. Until the first connection it reads "Connecting".
 */
export function LiveIndicator({ compact = false }: { compact?: boolean }) {
  const { live } = useRuntime();
  const status = useLiveStatus();
  const [wasLive, setWasLive] = useState(false);
  if (status === "live" && !wasLive) setWasLive(true);
  if (!live) return null;
  const [tone, label]: [DotTone, string] =
    status === "live" ? ["ok", "Live"]
    : !wasLive ? ["muted", "Connecting"]
    : status === "connecting" ? ["warn", "Reconnecting"]
    : ["danger", "Offline"];
  return <StatusDot tone={tone} label={label} hideLabel={compact} />;
}
