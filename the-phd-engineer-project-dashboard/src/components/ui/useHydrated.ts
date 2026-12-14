"use client";
import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False on the server and during hydration, true afterwards.
 *
 * >>> WHY it exists: a portal needs `document`, which the server does not have, and the first
 * client render must match the server's. Overlays render nothing until this turns true — without
 * a state update inside an effect.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
