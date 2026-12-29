import "server-only";
import { X509Certificate, createPublicKey, verify, type KeyObject } from "node:crypto";

/**
 * Firebase Authentication as the keeper of passwords and the door to Google sign-in
 * (`PHD_IDENTITY=firebase`; docs/build/README.md "Firebase Authentication: what was decided").
 *
 * >>> RULE: Firebase proves WHO someone is; the app still decides who comes in. Sessions, roles,
 * invitations, API tokens and the MCP sign-in stay the app's own (lib/auth/signIn.ts). This module
 * only asks Firebase "is this the password of that address?" or "who did Google just sign in?",
 * and checks the answer.
 * >>> RULE: no package. Every call is the Identity Toolkit REST API on `fetch`, and the ID token is
 * checked here by the rules Firebase publishes for a third-party JWT library (read on 20 Dec 2026 at
 * firebase.google.com/docs/auth/admin/verify-id-tokens): header `alg` RS256 and a `kid` that names
 * one of the certificates at SECURE_TOKEN_CERTS, kept for that answer's Cache-Control max-age;
 * `exp` in the future; `iat` and `auth_time` in the past; `aud` the project id; `iss`
 * `https://securetoken.google.com/<project>`; `sub` not empty. Then `sub` is the user's uid.
 * >>> RULE: an answer from Identity Toolkit is believed only through its ID token. A response body
 * says many things (`email`, `emailVerified`); only what the SIGNED token says is used, so a
 * stand-in or a man in the middle that cannot sign as Google cannot make anyone anybody.
 * >>> RESTRICTION: the Web API key (`PHD_FIREBASE_API_KEY`, kept in Secret Manager by the deploy) is
 * read at its one point of use, sent only to identitytoolkit.googleapis.com in a header (never in a
 * URL, where proxies log it), never logged and never returned.
 * >>> WHY the endpoint is a constant: the requests carry the API key and people's passwords. A
 * setting that could move them would be a setting that could send passwords anywhere.
 */

const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1";
export const SECURE_TOKEN_CERTS = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const TIMEOUT_MS = 10_000;
/** How far the clocks of Google and this server may disagree when `iat` and `exp` are read. */
const CLOCK_SKEW_S = 60;
/** A token issued longer ago than this is not fresh enough to sign someone in with: it was kept from somewhere. */
const FRESH_S = 5 * 60;

/* ── settings ─────────────────────────────────────────────────────────────────────────────── */

export type IdentityProvider = "app" | "firebase";

/**
 * Who keeps the passwords: `app` (scrypt hashes in this app's own database; the default) or
 * `firebase` (Firebase Authentication of PHD_FIREBASE_PROJECT).
 * >>> RULE: an unknown value throws, like an unknown database backend (lib/config.ts `pick`): read
 * as `app` it would quietly let people in with passwords the owner meant Firebase to keep.
 */
export function identityProvider(): IdentityProvider {
  const v = (process.env.PHD_IDENTITY || "").trim().toLowerCase();
  if (!v || v === "app") return "app";
  if (v === "firebase") return "firebase";
  throw new Error(`PHD_IDENTITY="${v.slice(0, 40)}" is not a known way to keep passwords (app, firebase)`);
}

/** The Firebase project, its Web API key, and whether its Google sign-in is to be offered. */
export interface FirebaseSettings { projectId: string; apiKey: string; google: boolean }

/** A Google Cloud project id: 6 to 30 of lower-case letters, digits and hyphens, a letter first, no hyphen last. */
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/**
 * The settings, or the reason they are not usable. Read at each call (never kept in a module
 * value), like every other secret in this app.
 * >>> WHY the project falls back to the Google Cloud project: on Cloud Run the Firebase project is
 * usually the same project, and the deploy writes both.
 */
export function firebaseSettings(): FirebaseSettings | { problem: string } {
  const projectId = (process.env.PHD_FIREBASE_PROJECT || process.env.PHD_GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "").trim();
  const apiKey = (process.env.PHD_FIREBASE_API_KEY || "").trim();
  if (!projectId) return { problem: "PHD_FIREBASE_PROJECT is not set: the dashboard does not know which Firebase project keeps the passwords." };
  if (!PROJECT_ID.test(projectId)) return { problem: `PHD_FIREBASE_PROJECT="${projectId.slice(0, 40)}" is not a project id.` };
  if (!apiKey) return { problem: "PHD_FIREBASE_API_KEY is not set: the Firebase project's Web API key is needed to ask it anything." };
  return { projectId, apiKey, google: (process.env.PHD_FIREBASE_GOOGLE || "").trim() === "1" };
}

/** Firebase keeps the passwords on this dashboard (whether or not it is set up well enough to ask). */
export function firebaseKeepsPasswords(): boolean {
  return identityProvider() === "firebase";
}

/** The settings when Firebase keeps the passwords AND can be asked; null otherwise. */
export function firebaseReady(): FirebaseSettings | null {
  if (!firebaseKeepsPasswords()) return null;
  const s = firebaseSettings();
  return "problem" in s ? null : s;
}

/* ── the ID token ─────────────────────────────────────────────────────────────────────────── */

/** What a checked Firebase ID token says. */
export interface FirebaseIdentity {
  /** the Firebase uid (`sub`) */
  uid: string;
  /** lower-case; null when the token carries none */
  email: string | null;
  emailVerified: boolean;
  /** `firebase.sign_in_provider`: "password", "google.com", … */
  signInProvider: string;
  /**
   * The Google account's own id (`firebase.identities["google.com"][0]`), when Google is linked to
   * this Firebase account. The same value Google calls `sub`, so a person who signed in with Google
   * before Firebase kept the passwords is still recognised.
   */
  googleId: string | null;
  githubId?: string;
  name: string;
}

interface CertCache { keys: Map<string, KeyObject>; until: number; missAt?: number }
const g = globalThis as unknown as { __phdFirebaseCerts?: CertCache };

/**
 * Google's signing key for `kid`, or null when Google has no such key.
 * >>> WHY kept for max-age and read again for an unknown `kid`: Google rotates the keys, and a token
 * signed with a new key can arrive before the kept copy runs out. A miss reads again at most once
 * every 30 seconds, so a flood of made-up key ids cannot become a flood of requests to Google.
 */
async function signingKey(kid: string, now: number): Promise<KeyObject | null> {
  const c = g.__phdFirebaseCerts;
  if (c && c.until > now) {
    if (c.keys.has(kid)) return c.keys.get(kid)!;
    if (c.missAt !== undefined && now - c.missAt < 30_000) return null;
  }
  const res = await fetch(SECURE_TOKEN_CERTS, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  if (!res.ok) throw new Error(`Google's signing keys could not be read (HTTP ${res.status})`);
  const body = (await res.json()) as Record<string, unknown>;
  const keys = new Map<string, KeyObject>();
  for (const [id, pem] of Object.entries(body)) {
    if (typeof pem !== "string") continue;
    try { keys.set(id, new X509Certificate(pem).publicKey); } catch { /* a certificate that does not parse is skipped */ }
  }
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1] ?? 0);
  g.__phdFirebaseCerts = { keys, until: now + Math.min(Math.max(maxAge, 60), 86_400) * 1000, missAt: keys.has(kid) ? undefined : now };
  return keys.get(kid) ?? null;
}

/** Tests: the public keys (PEM) to check tokens with, by key id, for an hour; or none, to read Google's again. */
export function setFirebaseKeysForTests(keys: Record<string, string> | null, now = Date.now()): void {
  if (!keys) { g.__phdFirebaseCerts = undefined; return; }
  g.__phdFirebaseCerts = { keys: new Map(Object.entries(keys).map(([id, pem]) => [id, createPublicKey(pem)])), until: now + 3_600_000 };
}

const jsonPart = (part: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
};

/**
 * Check a Firebase ID token for `projectId`: null when anything is wrong. Which check failed does
 * not matter to the person signing in, and is not worth telling a forger.
 * `now` in milliseconds (tests move it).
 */
export async function verifyIdToken(token: unknown, projectId: string, now = Date.now()): Promise<FirebaseIdentity | null> {
  if (typeof token !== "string" || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = jsonPart(parts[0]);
  const claims = jsonPart(parts[1]);
  if (!header || !claims) return null;
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 128) return null;

  const t = Math.floor(now / 1000);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  const exp = num(claims.exp), iat = num(claims.iat), authTime = num(claims.auth_time);
  if (!(exp > t - CLOCK_SKEW_S)) return null;
  if (!(iat <= t + CLOCK_SKEW_S) || !(authTime <= t + CLOCK_SKEW_S)) return null;
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) return null;
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128) return null;
  // >>> Fresh: the token comes from the sign-in this request just made, not one kept from earlier.
  if (!(t - iat <= FRESH_S) || !(t - authTime <= FRESH_S)) return null;

  let key: KeyObject | null;
  try { key = await signingKey(header.kid, now); } catch { return null; }
  if (!key) return null;
  let ok = false;
  try { ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url")); } catch { ok = false; }
  if (!ok) return null;

  const fb = (claims.firebase && typeof claims.firebase === "object" ? claims.firebase : {}) as Record<string, unknown>;
  const ids = (fb.identities && typeof fb.identities === "object" ? fb.identities : {}) as Record<string, unknown>;
  const github = Array.isArray(ids["github.com"]) ? ids["github.com"][0] : null;
  const google = Array.isArray(ids["google.com"]) ? (ids["google.com"] as unknown[])[0] : null;
  return {
    uid: claims.sub,
    email: typeof claims.email === "string" && claims.email ? claims.email.trim().toLowerCase() : null,
    emailVerified: claims.email_verified === true,
    signInProvider: typeof fb.sign_in_provider === "string" ? fb.sign_in_provider : "",
    ...(typeof github === "string" && /^\d{1,24}$/.test(github) ? { githubId: github } : {}),
    googleId: typeof google === "string" && google && google.length <= 128 ? google : null,
    name: typeof claims.name === "string" ? claims.name : "",
  };
}

/* ── the REST calls ───────────────────────────────────────────────────────────────────────── */

/**
 * What can go wrong, in the app's words (lib/auth/signIn.ts SIGN_IN_MESSAGE has a sentence for each).
 *   bad_credentials       wrong password or no such account: ONE answer, so the form cannot tell them apart
 *   disabled              the account is turned off in Firebase
 *   exists                a sign-up for an address Firebase already has
 *   weak_password         Firebase's own password policy refused it
 *   firebase_throttled    Firebase is slowing down sign-ins from here
 *   firebase_off          Firebase is not set up for this (the key, email sign-in or Google is off there)
 *   provider_unreachable  no answer, or one that could not be believed
 */
export type FirebaseError =
  | "bad_credentials" | "disabled" | "exists" | "weak_password" | "firebase_throttled" | "firebase_off" | "provider_unreachable";

/**
 * Firebase's error (`error.message`, such as "INVALID_LOGIN_CREDENTIALS" or "WEAK_PASSWORD : …";
 * the Google API's own `details[].reason` for a key it refuses) → ours. Names from the Identity
 * Platform error-codes page and from asking the real endpoint with a made-up key (20 Dec 2026).
 */
export function firebaseError(message: unknown, reason?: unknown): FirebaseError {
  const m = typeof message === "string" ? message.split(":")[0].trim() : "";
  switch (m) {
    case "INVALID_LOGIN_CREDENTIALS": case "EMAIL_NOT_FOUND": case "INVALID_PASSWORD": case "INVALID_EMAIL": case "MISSING_PASSWORD":
      return "bad_credentials";
    case "USER_DISABLED": return "disabled";
    case "EMAIL_EXISTS": return "exists";
    case "WEAK_PASSWORD": case "PASSWORD_DOES_NOT_MEET_REQUIREMENTS": return "weak_password";
    case "TOO_MANY_ATTEMPTS_TRY_LATER": return "firebase_throttled";
    case "OPERATION_NOT_ALLOWED": case "CONFIGURATION_NOT_FOUND": case "PROJECT_NOT_FOUND": case "ADMIN_ONLY_OPERATION":
    case "UNAUTHORIZED_DOMAIN": case "INVALID_CONTINUE_URI":
      return "firebase_off";
  }
  // The reasons are Google's own list (google/api/error_reason.proto). `API_KEY_…_BLOCKED`: a limit on the key (to certain APIs,
  // websites, addresses or phone apps) shuts this server out. Only the first of the five was known here, so the others read as a
  // fault of the network, and the owner looked in the wrong place (#card1918).
  if (typeof reason === "string" && /^(API_KEY_(INVALID|[A-Z_]+_BLOCKED)|ACCESS_DENIED|SERVICE_DISABLED)$/.test(reason)) return "firebase_off";
  if (reason === "RATE_LIMIT_EXCEEDED") return "firebase_throttled";
  return "provider_unreachable";
}

type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; error: FirebaseError };

async function call(s: FirebaseSettings, method: string, body: Record<string, unknown>): Promise<Answer> {
  try {
    const res = await fetch(`${IDENTITY_TOOLKIT}/accounts:${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": s.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && data) return { ok: true, body: data };
    const err = (data?.error && typeof data.error === "object" ? data.error : {}) as { message?: unknown; details?: unknown };
    const details = Array.isArray(err.details) ? (err.details as Array<Record<string, unknown>>) : [];
    return { ok: false, error: firebaseError(err.message, details.find((d) => typeof d?.reason === "string")?.reason) };
  } catch {
    return { ok: false, error: "provider_unreachable" };
  }
}

/** The checked identity behind an answer that carries an `idToken`, and that token (for one follow-up call). */
export type Proved = { who: FirebaseIdentity; idToken: string };

async function proved(s: FirebaseSettings, a: Answer): Promise<Proved | { error: FirebaseError }> {
  if (!a.ok) return { error: a.error };
  const who = await verifyIdToken(a.body.idToken, s.projectId);
  return who ? { who, idToken: a.body.idToken as string } : { error: "provider_unreachable" };
}

/** Is `password` the password of `email` in Firebase? */
export async function firebasePasswordSignIn(s: FirebaseSettings, email: string, password: string): Promise<Proved | { error: FirebaseError }> {
  return proved(s, await call(s, "signInWithPassword", { email, password, returnSecureToken: true }));
}

/** Make a Firebase account with this address and password (the owner claim, joining by invitation). */
export async function firebaseSignUp(s: FirebaseSettings, email: string, password: string, name: string): Promise<Proved | { error: FirebaseError }> {
  return proved(s, await call(s, "signUp", { email, password, ...(name ? { displayName: name } : {}), returnSecureToken: true }));
}

/** Change the password of the account whose fresh sign-in gave `idToken`. */
export async function firebaseSetPassword(s: FirebaseSettings, idToken: string, password: string): Promise<{ ok: true } | { error: FirebaseError }> {
  const a = await call(s, "update", { idToken, password, returnSecureToken: true });
  return a.ok ? { ok: true } : { error: a.error };
}

/**
 * Ask Firebase to email a password-reset link. Firebase writes and sends the email and shows the
 * page where the new password is typed; `continueUrl` is where that page sends the person after.
 * >>> The answer never says whether the address has an account. Without email enumeration
 * protection Firebase answers EMAIL_NOT_FOUND for an unknown address; that counts as sent here.
 */
export async function firebaseSendReset(s: FirebaseSettings, email: string, continueUrl: string): Promise<{ ok: true } | { error: FirebaseError }> {
  const a = await call(s, "sendOobCode", { requestType: "PASSWORD_RESET", email, continueUrl });
  if (a.ok || a.error === "bad_credentials") return { ok: true };
  return { error: a.error };
}

/**
 * Google sign-in through Firebase, first half: the address to send the browser to.
 * `continueUri` is where Google sends the browser back (our callback); `sessionId` ties that answer
 * to THIS browser (it travels in the sealed cookie and is never shown).
 * >>> WHY the authorization-code flow (`authFlowType: CODE_FLOW`): Google's answer is a one-time code
 * that Firebase trades server to server. The default flow puts a Google token in the address.
 */
export async function firebaseGoogleStart(s: FirebaseSettings, continueUri: string, sessionId: string): Promise<{ url: string } | { error: FirebaseError }> {
  const a = await call(s, "createAuthUri", {
    providerId: "google.com", continueUri, sessionId, authFlowType: "CODE_FLOW", oauthScope: "openid email profile",
    customParameter: { prompt: "select_account" },
  });
  if (!a.ok) return { error: a.error };
  const url = typeof a.body.authUri === "string" ? a.body.authUri : "";
  // >>> The browser is sent only to Google's own sign-in page, whatever the answer said.
  try { if (new URL(url).origin !== "https://accounts.google.com") return { error: "provider_unreachable" }; } catch { return { error: "provider_unreachable" }; }
  return { url };
}

/**
 * What the self-check needs: the Firebase project's public sign-in settings, read with the key.
 * One request (`GET v1/projects`: "a project's public Identity Toolkit configuration"), so a wrong
 * or restricted key shows up on Settings → Cloud instead of at someone's sign-in.
 */
export async function firebaseProbe(s: FirebaseSettings): Promise<{ projectId: string | null; authorizedDomains: string[] } | { error: FirebaseError }> {
  try {
    const res = await fetch(`${IDENTITY_TOOLKIT}/projects`, {
      headers: { "x-goog-api-key": s.apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error",
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !data) {
      const err = (data?.error && typeof data.error === "object" ? data.error : {}) as { message?: unknown; details?: unknown };
      const details = Array.isArray(err.details) ? (err.details as Array<Record<string, unknown>>) : [];
      return { error: firebaseError(err.message, details.find((d) => typeof d?.reason === "string")?.reason) };
    }
    const domains = Array.isArray(data.authorizedDomains) ? data.authorizedDomains.filter((d): d is string => typeof d === "string") : [];
    return { projectId: typeof data.projectId === "string" ? data.projectId : null, authorizedDomains: domains };
  } catch {
    return { error: "provider_unreachable" };
  }
}

/**
 * Second half: Google sent the browser back to `requestUri` (the whole address it came back to, its
 * answer in the query). Firebase trades it and says who it was.
 */
export async function firebaseGoogleFinish(s: FirebaseSettings, requestUri: string, sessionId: string): Promise<Proved | { error: FirebaseError }> {
  const p = await proved(s, await call(s, "signInWithIdp", { requestUri, sessionId, returnSecureToken: true, returnIdpCredential: false }));
  if ("error" in p) return p;
  // Only a sign-in Google made counts through this door.
  return p.who.signInProvider === "google.com" ? p : { error: "provider_unreachable" };
}
