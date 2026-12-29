import "server-only";
import type { CloudCheck } from "../cloudStatus";
import { firebaseKeepsPasswords, firebaseProbe, firebaseSettings, type FirebaseError } from "./firebase";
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

const FIREBASE_FIX: Record<FirebaseError, string> = {
  firebase_off: "Check the Web API key (Firebase console → Project settings → General), that it is not limited to certain websites or IP addresses (Google Cloud console → APIs & Services → Credentials → the key → Application restrictions: None), and that Email/Password is enabled (Authentication → Sign-in method). Then run the deploy again: deploy/README.md, \"Sign-in with Firebase Authentication\".",
  provider_unreachable: "Firebase could not be reached from the dashboard. If this persists, check the service's network settings.",
  firebase_throttled: "Firebase is slowing requests down. Open this page again in a few minutes.",
  bad_credentials: "", disabled: "", exists: "", weak_password: "",
};

/**
 * The self-check's \"Passwords\" line when Firebase keeps them (`PHD_IDENTITY=firebase`): which
 * project, whether its key works (one read of its public settings), and whether the dashboard's
 * own address may receive Google sign-ins. Null when the app keeps its own passwords: there is
 * nothing outside to check.
 * >>> A failure here is `fail`, not `warn`: with Firebase chosen and not answering, nobody can sign in
 * with a password (lib/auth/signIn.ts `passwordKeeper` fails closed).
 */
export async function firebaseCheck(publicHost: string | null): Promise<CloudCheck | null> {
  if (!firebaseKeepsPasswords()) return null;
  const label = "Passwords (Firebase)";
  const s = firebaseSettings();
  if ("problem" in s) {
    return { id: "firebase", label, state: "fail", detail: `Firebase Authentication is chosen (PHD_IDENTITY=firebase), but ${s.problem.charAt(0).toLowerCase()}${s.problem.slice(1)}`, fix: FIREBASE_FIX.firebase_off };
  }
  const probe = await firebaseProbe(s);
  if ("error" in probe) {
    return { id: "firebase", label, state: "fail", detail: `Firebase Authentication of the project ${s.projectId} did not answer with this key (${probe.error}). Nobody can sign in with a password until it does.`, fix: FIREBASE_FIX[probe.error] || FIREBASE_FIX.firebase_off };
  }
  const google = s.google ? " Google sign-in goes through Firebase." : " Google sign-in is off in Firebase.";
  if (s.google && publicHost && !probe.authorizedDomains.includes(publicHost)) {
    return {
      id: "firebase", label, state: "warn",
      detail: `Firebase Authentication of the project ${s.projectId} answers, and keeps the passwords.${google} But ${publicHost} is not one of its authorized domains, so Google sign-in will be refused.`,
      fix: `Firebase console → Authentication → Settings → Authorized domains → Add domain: ${publicHost}`,
    };
  }
  return { id: "firebase", label, state: "ok", detail: `Firebase Authentication of the project ${s.projectId} answers, and keeps the passwords.${google}` };
}
