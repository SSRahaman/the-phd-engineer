import "server-only";
import { getDocStore } from "../store";
import { SETTINGS } from "../store/collections";
import { changeDoc } from "../store/docs";
import { deployCommand } from "../runtime";
import { evictAllCredentials } from "./credentialCache";
import { firebaseKeepsPasswords } from "./firebase";
import { providerConfigured } from "./providers";
import type { UserDoc } from "./users";

/**
 * How people may sign in to this workspace — the owner's choices, made in Access → Sign-in.
 *
 *   methods            which ways in are switched on: email and password, Google, GitHub
 *   multipleSessions   may one person be signed in on several browsers at once (on by default)
 *   maxSessions        with that on, at most this many at once (null = no limit)
 *   sessionDays        how long a browser sign-in lasts, counted from when it was made
 *
 * Kept in the settings store (`settings/signIn`), read through a short cache.
 *
 * >>> A PROVIDER NEEDS TWO THINGS TO BE ON: its client id and secret in the environment (or the
 * deploy's secret store — never in the database; `providerConfigured`) AND this switch. The switch
 * defaults to on, so a provider that is set up works exactly as before this setting existed, and
 * an owner who switched it off keeps it off when the provider is set up again.
 * >>> RULE: nobody is locked out by this setting. A change is refused when it leaves no way in
 * that is set up, or none that the owner making the change can use themself (`lockoutProblem`).
 * And if the environment later loses the last switched-on provider (a redeploy that removes its
 * secret), email and password counts as on again (`activeMethods`, `fallback`) and the self-check
 * says so — a workspace with no way in could not be repaired from inside the app.
 * >>> RULE: switching a method off refuses NEW sign-ins by it (the login route, the provider's
 * start and callback, joining by an invitation link with a password). It does not end anyone's
 * sign-in: the owner does that separately, per person, in Access.
 * >>> Device tokens (`phd login`), API tokens and apps connected by OAuth are not browser sign-ins
 * and are not touched by any of this.
 */

export const SIGN_IN_METHODS = ["password", "google", "github"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];
export const METHOD_LABEL: Record<SignInMethod, string> = { password: "Email and password", google: "Google", github: "GitHub" };

/** The bounds of the two numbers. A sign-in that lasts minutes is a nuisance; one that lasts a year is a stolen laptop's gift. */
export const SESSION_DAYS = { min: 1, max: 90, default: 30 } as const;
/** "Several at once, at most N": 1 is the same as "one at a time", and past 50 a limit is not one. */
export const SESSION_LIMIT = { min: 2, max: 50 } as const;

export interface SignInSettings {
  methods: Record<SignInMethod, boolean>;
  multipleSessions: boolean;
  maxSessions: number | null;
  sessionDays: number;
}

export const DEFAULT_SIGN_IN: SignInSettings = Object.freeze({
  methods: Object.freeze({ password: true, google: true, github: true }),
  multipleSessions: true,
  maxSessions: null,
  sessionDays: SESSION_DAYS.default,
}) as SignInSettings;

const SETTINGS_ID = "signIn";

const whole = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const within = (n: number | null, b: { min: number; max: number }): n is number => n !== null && n >= b.min && n <= b.max;

/** What is stored, made safe to use: anything missing or out of bounds reads as its default. */
export function normalizeSettings(raw: unknown): SignInSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const m = (r.methods && typeof r.methods === "object" ? r.methods : {}) as Record<string, unknown>;
  const days = whole(r.sessionDays);
  const max = whole(r.maxSessions);
  return {
    methods: {
      password: typeof m.password === "boolean" ? m.password : true,
      google: typeof m.google === "boolean" ? m.google : true,
      github: typeof m.github === "boolean" ? m.github : true,
    },
    multipleSessions: typeof r.multipleSessions === "boolean" ? r.multipleSessions : true,
    maxSessions: within(max, SESSION_LIMIT) ? max : null,
    sessionDays: within(days, SESSION_DAYS) ? days : SESSION_DAYS.default,
  };
}

/** How many browser sessions one person may hold at once; null = no limit. */
export function sessionLimit(s: SignInSettings): number | null {
  return s.multipleSessions ? s.maxSessions : 1;
}

export function sessionLifetimeMs(s: SignInSettings): number {
  return s.sessionDays * 86_400_000;
}

export type Configured = (m: SignInMethod) => boolean;
/** Email and password needs nothing outside the app; a provider needs its client id and secret. */
export const configuredNow: Configured = (m) => m === "password" || providerConfigured(m);

/**
 * The methods that actually let someone in: switched on AND set up.
 * `fallback` — none would be, so email and password is counted as on (see the RULE at the top).
 */
export function activeMethods(s: SignInSettings, configured: Configured = configuredNow): { on: Record<SignInMethod, boolean>; fallback: boolean } {
  const on = { password: false, google: false, github: false } as Record<SignInMethod, boolean>;
  for (const m of SIGN_IN_METHODS) on[m] = s.methods[m] && configured(m);
  if (SIGN_IN_METHODS.some((m) => on[m])) return { on, fallback: false };
  return { on: { ...on, password: true }, fallback: true };
}

/**
 * Could this person sign in by `m` today? Email and password: they have a password. A provider:
 * their account is linked to it — they signed in with it before.
 * >>> WHY linked and not "their email might be a Google account": the server cannot know that.
 * Counting only what it has seen work is what makes the lock-out rule a promise.
 */
export type SignInFacts = Pick<UserDoc, "passwordHash" | "googleSub" | "githubId"> & Pick<Partial<UserDoc>, "firebasePassword">;

/**
 * >>> A password counts where it is CHECKED: with Firebase keeping the passwords
 * (`firebaseKeeps`, PHD_IDENTITY=firebase) a password Firebase holds is usable, and so is a hash
 * here that has not moved yet (the first sign-in moves it, lib/auth/signIn.ts). With the app
 * keeping them, only a hash here: a password Firebase kept before a switch back is out of reach.
 */
export function usableBy(user: SignInFacts, m: SignInMethod, firebaseKeeps = firebaseKeepsPasswords()): boolean {
  if (m === "password") return Boolean(user.passwordHash) || (firebaseKeeps && user.firebasePassword === true);
  if (m === "google") return Boolean(user.googleSub);
  return Boolean(user.githubId);
}

/** Why `next` would lock someone out — the owner making the change in particular — or null when it is safe. */
export function lockoutProblem(next: SignInSettings, actor: SignInFacts, configured: Configured = configuredNow): string | null {
  const on = SIGN_IN_METHODS.filter((m) => next.methods[m] && configured(m));
  if (on.length === 0) return "At least one way of signing in must stay on. Nobody could sign in otherwise.";
  if (!on.some((m) => usableBy(actor, m))) {
    const yours = SIGN_IN_METHODS.filter((m) => usableBy(actor, m)).map((m) => METHOD_LABEL[m]);
    return `You would not be able to sign in again: you sign in with ${yours.length ? yours.join(" or ") : "none of these"}, and that would be off. `
      + "Keep one of yours on, or first set a password (Access → Password) or sign in once with the provider you want to keep, so your account is linked to it.";
  }
  return null;
}

/**
 * A change from the Access page, checked field by field. A value out of bounds is refused with
 * words, never quietly clamped — the owner must see what was saved.
 * >>> RULE: a setting that does not exist is refused too, and not left out beside one that does: `multiSessions: false` was to
 * keep each person to one browser, and there was no limit (#card1797).
 */
export function applyPatch(cur: SignInSettings, body: unknown, configured: Configured = configuredNow): { next: SignInSettings } | { error: string } {
  const no = (why: string) => ({ error: `${why} Nothing was saved.` });
  if (!body || typeof body !== "object" || Array.isArray(body)) return no("Send the settings to change as a JSON object.");
  const b = body as Record<string, unknown>;
  const next: SignInSettings = { ...cur, methods: { ...cur.methods } };
  let changed = false;

  if (Object.keys(b).some((k) => b[k] != null && !Object.hasOwn(DEFAULT_SIGN_IN, k))) return no(`One of these settings does not exist. There are ${Object.keys(DEFAULT_SIGN_IN).join(", ")}.`);
  if (b.methods !== undefined) {
    if (!b.methods || typeof b.methods !== "object" || Array.isArray(b.methods)) return no("methods must be an object of switches.");
    for (const [k, v] of Object.entries(b.methods as Record<string, unknown>)) {
      if (!(SIGN_IN_METHODS as readonly string[]).includes(k)) return no(`One of these ways to sign in does not exist. There are ${SIGN_IN_METHODS.join(", ")}.`);
      if (typeof v !== "boolean") return no(`methods.${k} must be true or false.`);
      const m = k as SignInMethod;
      // >>> A provider can be switched ON only once it is set up: a switch that does nothing would
      // tell the owner it works. Switching one OFF ahead of time is allowed.
      if (v && !cur.methods[m] && !configured(m)) return no(`${METHOD_LABEL[m]} sign-in is not set up yet. Add its client id and secret first.`);
      next.methods[m] = v;
      changed = true;
    }
  }
  if (b.multipleSessions !== undefined) {
    if (typeof b.multipleSessions !== "boolean") return no("multipleSessions must be true or false.");
    next.multipleSessions = b.multipleSessions;
    changed = true;
  }
  if (b.maxSessions !== undefined) {
    const n = whole(b.maxSessions);
    if (b.maxSessions !== null && !within(n, SESSION_LIMIT)) return no(`maxSessions must be a whole number from ${SESSION_LIMIT.min} to ${SESSION_LIMIT.max}, or null for no limit.`);
    next.maxSessions = b.maxSessions === null ? null : n;
    changed = true;
  }
  if (b.sessionDays !== undefined) {
    const n = whole(b.sessionDays);
    if (!within(n, SESSION_DAYS)) return no(`sessionDays must be a whole number from ${SESSION_DAYS.min} to ${SESSION_DAYS.max}.`);
    next.sessionDays = n;
    changed = true;
  }
  if (!changed) return { error: "nothing to change" };
  return { next };
}

/** What changed, for the audit trail: "Google off, one browser at a time". */
export function describeChange(a: SignInSettings, b: SignInSettings): string {
  const parts: string[] = [];
  for (const m of SIGN_IN_METHODS) if (a.methods[m] !== b.methods[m]) parts.push(`${METHOD_LABEL[m]} ${b.methods[m] ? "on" : "off"}`);
  const limit = (s: SignInSettings) => {
    const n = sessionLimit(s);
    return n === 1 ? "one browser at a time" : n === null ? "any number of browsers at once" : `up to ${n} browsers at once`;
  };
  if (limit(a) !== limit(b)) parts.push(limit(b));
  if (a.sessionDays !== b.sessionDays) parts.push(`a sign-in lasts ${b.sessionDays} day${b.sessionDays === 1 ? "" : "s"}`);
  return parts.join(", ") || "no change";
}

/**
 * How to set a provider up on THIS deployment, in a sentence. The redirect address is given
 * separately (`callbackUrl`). Names environment variables and commands, never a secret.
 * >>> WHY it depends on where the app runs: the secret lives in the deploy's own store (Secret
 * Manager on Google Cloud, the Mac's secret store under the Mac mini kit), so the step that
 * puts it there is the deploy's, not this app's — the app never keeps a client secret itself.
 */
export function setUpHint(m: "google" | "github"): string {
  // With Firebase keeping the passwords, Google is turned on in Firebase, not with a client of the app's own.
  if (m === "google" && firebaseKeepsPasswords()) {
    return "Google sign-in goes through Firebase on this dashboard. Turn it on in the Firebase console (Authentication → Sign-in method → Google), add this dashboard's address to Authentication → Settings → Authorized domains, register the redirect address below with the OAuth client Firebase made, then "
      + (process.env.K_SERVICE ? `run ${deployCommand()} again (deploy/GOOGLE-UTHO.md, "Before you start").` : "set PHD_FIREBASE_GOOGLE=1 in this server's environment and restart it.");
  }
  if (m === "github" && firebaseKeepsPasswords()) {
    return "Enable GitHub in Firebase Authentication, register the Firebase callback with GitHub, then configure PHD_FIREBASE_GITHUB_WEB_KEY with a separate browser key restricted to this dashboard and the Firebase auth domain.";
  }
  const env = m === "google" ? "GOOGLE_OAUTH_CLIENT" : "GITHUB_OAUTH_CLIENT";
  const name = METHOD_LABEL[m];
  const create = `Create an OAuth client with ${name} and register the redirect address below with it.`;
  if (process.env.K_SERVICE) {
    // The script names every secret after the service (SECRET_GOOGLE there).
    return `${create} Store its secret in Secret Manager as ${process.env.K_SERVICE}-${m}-oauth-secret, then run ${deployCommand()} again with ${env}_ID set to its client id (deploy/README.md, "Sign in with Google or GitHub", has the commands).`;
  }
  if (process.env.PHD_PLATFORM?.trim() === "macmini") {
    return `${create} Then, on the Mac, run bash deploy/macmini/setup.sh --${m}-client-id <client id> from your clone (or the setup wizard again): it asks for the secret and keeps it in the Mac's secret store.`;
  }
  return `${create} Then set ${env}_ID and ${env}_SECRET in this server's environment and restart it.`;
}

/* ── the store, behind a short cache ──────────────────────────────────────────────────────── */

/**
 * >>> WHY a cache: the proxy reads this for every browser session it has not seen in the last 30
 * seconds, and every sign-in reads it. 15 seconds bounds how long another instance keeps the old
 * choice after a change; the instance that saved it forgets at once.
 * >>> On globalThis for the same reason as the credential cache: the proxy and the route
 * handlers may be separate module graphs in one process.
 */
const CACHE_MS = 15_000;
const g = globalThis as unknown as { __phdSignIn?: { value: SignInSettings; until: number } };

export async function getSignInSettings(now = Date.now()): Promise<SignInSettings> {
  const hit = g.__phdSignIn;
  if (hit && hit.until > now) return hit.value;
  const value = normalizeSettings(await (await getDocStore()).get(SETTINGS, SETTINGS_ID));
  g.__phdSignIn = { value, until: now + CACHE_MS };
  return value;
}

/**
 * Change the settings. `next` gets what is stored now, and answers null to leave them.
 * >>> RULE: never worked out from `getSignInSettings`. That copy can be 15 seconds old, and saving it brought back a
 * way in that had just been switched off on another instance (#card1566).
 */
export async function changeSignInSettings(by: string, next: (cur: SignInSettings) => SignInSettings | null): Promise<void> {
  let saved = false;
  const now = await changeDoc<SignInSettings & { updatedAt: string; updatedBy: string }>(await getDocStore(), SETTINGS, SETTINGS_ID, (row) => {
    const to = next(normalizeSettings(row));
    saved = Boolean(to);
    return to && { ...to, updatedAt: new Date().toISOString(), updatedBy: by };
  });
  g.__phdSignIn = { value: normalizeSettings(now), until: Date.now() + CACHE_MS };
  // A shorter lifetime applies to sign-ins already made: forget the principals this instance holds.
  if (saved) evictAllCredentials();
}

/** Forget the cached copy (tests; and a reader that must see a change made on another instance). */
export function forgetSignInSettings(): void {
  g.__phdSignIn = undefined;
}

/**
 * Did the owner switch `m` off (and the lock-out fallback does not bring it back)?
 * >>> The sign-in routes ask THIS, not `methodOn`: whether a provider is set up is already
 * answered where it is used (`authorizeUrl` and `identify` say `provider_off`), and the two
 * refusals mean different things to the person — "not set up" and "switched off here".
 */
export async function methodSwitchedOff(m: SignInMethod): Promise<boolean> {
  const s = await getSignInSettings();
  if (s.methods[m]) return false;
  return !(m === "password" && activeMethods(s).fallback);
}
