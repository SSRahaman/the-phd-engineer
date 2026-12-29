import "server-only";
import type { CloudCheck } from "../cloudStatus";
import { deployCommand, redeployHint } from "../runtime";
import { firebaseKeepsPasswords, firebaseProbe, firebaseSettings, identityProvider, type FirebaseError } from "./firebase";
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

/**
 * A PHD_IDENTITY that the app does not know stops every way in. Null when the setting is fine.
 * >>> WHY a check of its own, before the others: both lines about the sign-in read this setting, so both said the same, and to open
 * the page again in a few minutes. Waiting mends no typing mistake (#card1918).
 */
export function identityCheck(): CloudCheck | null {
  try { identityProvider(); return null; } catch { /* what was typed is said here */ }
  return {
    id: "providers", label: "Sign-in", state: "fail",
    detail: `Nobody can sign in. The setting PHD_IDENTITY is "${(process.env.PHD_IDENTITY ?? "").trim().slice(0, 40)}", and the dashboard knows only app and firebase.`,
    fix: process.env.K_SERVICE ? `Run ${deployCommand()} --identity app if this dashboard keeps the passwords, or with --identity firebase if Firebase does.`
      // The Mac's setup writes the settings file anew, and this setting is not in it.
      : process.env.PHD_PLATFORM?.trim() === "macmini" ? redeployHint()
      : `Set PHD_IDENTITY to app if this dashboard keeps the passwords, or to firebase if Firebase does. ${redeployHint()}`,
  };
}

export async function signInCheck(): Promise<CloudCheck> {
  return describeSignIn(await getSignInSettings());
}

const FIREBASE_FIX: Record<FirebaseError, string> = {
  firebase_off: "Check the Web API key (Firebase console → Project settings → General), that it is not limited to certain websites or IP addresses (Google Cloud console → APIs & Services → Credentials → the key → Application restrictions: None), that its API restrictions on the same page, if it has any, hold Identity Toolkit API and Token Service API, and that Email/Password is enabled (Firebase console → Authentication → Sign-in method).",
  provider_unreachable: "Firebase could not be reached from the dashboard. If this persists, check the service's network settings.",
  firebase_throttled: "Firebase is slowing requests down. Open this page again in a few minutes.",
  bad_credentials: "", disabled: "", exists: "", weak_password: "",
};

/** What is changed at Google counts at once. Another key has to reach the app first. */
const anotherKey = () => process.env.K_SERVICE
  ? ` To use another key, store it and run ${deployCommand()} again: deploy/README.md, "Sign-in with Firebase Authentication".`
  : " To use another key, set PHD_FIREBASE_API_KEY in this server's environment and restart it.";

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
    return { id: "firebase", label, state: "fail", detail: `Firebase Authentication is chosen (PHD_IDENTITY=firebase), but ${s.problem}`,
      fix: `Firebase console → Project settings → General shows the project's id and its Web API key. ${process.env.K_SERVICE ? redeployHint() : "Set PHD_FIREBASE_PROJECT and PHD_FIREBASE_API_KEY in this server's environment and restart it."}` };
  }
  const probe = await firebaseProbe(s);
  if ("error" in probe) {
    const other = probe.error !== "firebase_off" && FIREBASE_FIX[probe.error];
    return { id: "firebase", label, state: "fail", detail: `Firebase Authentication of the project ${s.projectId} did not answer with this key (${probe.error}). Nobody can sign in with a password until it does.`, fix: other || FIREBASE_FIX.firebase_off + anotherKey() };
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
