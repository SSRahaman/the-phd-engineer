import "server-only";
import type { CloudCheck } from "../cloudStatus";
import { METHOD_LABEL, SIGN_IN_METHODS, activeMethods, configuredNow, getSignInSettings, sessionLimit, type Configured, type SignInSettings } from "./signInSettings";

/**
 * The self-check's "Sign-in" line (Settings → Cloud): which ways in are on, which the owner
 * switched off, which are not set up, and the rules for browsers — so the owner reads in one place
 * what Access → Sign-in decided and what the environment allows.
 * >>> A warning, never a failure, and only when no switched-on way in is set up (email and
 * password is then on by the lock-out rule): the deployment works, but not the way the owner chose.
 */
export function describeSignIn(s: SignInSettings, configured: Configured = configuredNow): CloudCheck {
  const { on, fallback } = activeMethods(s, configured);
  const names = (pick: (m: (typeof SIGN_IN_METHODS)[number]) => boolean) => SIGN_IN_METHODS.filter(pick).map((m) => METHOD_LABEL[m]).join(", ");
  const parts = [`On: ${names((m) => on[m])}.`];
  const switchedOff = names((m) => !on[m] && configured(m));
  if (switchedOff) parts.push(`Switched off in Access → Sign-in: ${switchedOff}.`);
  const notSetUp = names((m) => !configured(m));
  if (notSetUp) parts.push(`Not set up: ${notSetUp} (optional; Access → Sign-in says how).`);
  const n = sessionLimit(s);
  parts.push(`${n === 1 ? "One browser per person at a time" : n === null ? "Any number of browsers per person" : `Up to ${n} browsers per person`}; a sign-in lasts ${s.sessionDays} day${s.sessionDays === 1 ? "" : "s"}.`);
  if (!fallback) return { id: "providers", label: "Sign-in", state: "ok", detail: parts.join(" ") };
  return {
    id: "providers", label: "Sign-in", state: "warn",
    detail: `None of the ways in that are switched on is set up, so email and password is on to keep the workspace reachable. ${parts.join(" ")}`,
    fix: "Set the provider up again, or choose other ways in under Access → Sign-in.",
  };
}

export async function signInCheck(): Promise<CloudCheck> {
  return describeSignIn(await getSignInSettings());
}
