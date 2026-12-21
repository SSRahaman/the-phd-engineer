import "server-only";
import { firebaseKeepsPasswords, firebaseReady } from "./firebase";

/**
 * "Continue with Google / GitHub" — the two outside identity providers.
 *
 * Each is optional and switches on when its client id + secret are in the environment
 * (`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_CLIENT_ID` /
 * `GITHUB_OAUTH_CLIENT_SECRET`). The redirect URI to register with the provider is
 * `<public origin>/api/auth/<provider>/callback`.
 *
 * >>> RULE: a provider only tells us WHO someone is. Whether that person may come in is decided
 * by `lib/auth/signIn.ts` (existing account, invitation, allow-list, or the one-time owner claim).
 * >>> RULE: only an email the provider has VERIFIED counts. An unverified address is a claim
 * anyone can type into a sign-up form — accepting it would let a stranger take over the account
 * that owns that address here.
 * >>> RESTRICTION: the client secret is read from the environment at its one point of use and is
 * sent only to the provider's token endpoint. It is never logged and never returned.
 */

export type Provider = "google" | "github";

export function isProvider(s: string): s is Provider {
  return s === "google" || s === "github";
}

function creds(p: Provider): { id: string; secret: string } | null {
  const id = (p === "google" ? process.env.GOOGLE_OAUTH_CLIENT_ID : process.env.GITHUB_OAUTH_CLIENT_ID)?.trim();
  const secret = (p === "google" ? process.env.GOOGLE_OAUTH_CLIENT_SECRET : process.env.GITHUB_OAUTH_CLIENT_SECRET)?.trim();
  return id && secret ? { id, secret } : null;
}

/**
 * Does Google sign-in go through Firebase on this dashboard? (`PHD_IDENTITY=firebase`.)
 * >>> RULE: when Firebase keeps the passwords, Google goes through Firebase too, and the app's own
 * Google client (GOOGLE_OAUTH_CLIENT_ID) is NOT used even if it is set: two doors to the same
 * account, checked two ways, is one more thing to get wrong. The deploy refuses to set both.
 */
export function googleViaFirebase(): boolean {
  return firebaseKeepsPasswords();
}

/** The popup uses its own referrer-restricted Web SDK key. Never serialize the server settings. */
export function firebaseGithubClient() {
  const apiKey = process.env.PHD_FIREBASE_GITHUB_WEB_KEY?.trim();
  if (!apiKey || !firebaseKeepsPasswords() || creds("github")) return null;
  const fb = firebaseReady();
  if (!fb || apiKey === fb.apiKey) return null;
  return { projectId: fb.projectId, authDomain: fb.projectId + ".firebaseapp.com", apiKey };
}

export function providerConfigured(p: Provider): boolean {
  if (p === "github" && firebaseGithubClient()) return true;
  if (p === "google" && googleViaFirebase()) return firebaseReady()?.google === true;
  return creds(p) !== null;
}

export function callbackUrl(origin: string, p: Provider): string {
  const client = p === "github" && firebaseGithubClient();
  if (client) return "https://" + client.authDomain + "/__/auth/handler";
  return `${origin}/api/auth/${p}/callback`;
}

export function authorizeUrl(p: Provider, a: { origin: string; state: string; challenge: string }): string | null {
  // Google through Firebase starts elsewhere (the start route asks Firebase for the address).
  if (p === "google" && googleViaFirebase()) return null;
  const c = creds(p);
  if (!c) return null;
  if (p === "google") {
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({
      client_id: c.id, redirect_uri: callbackUrl(a.origin, p), response_type: "code", scope: "openid email profile",
      state: a.state, code_challenge: a.challenge, code_challenge_method: "S256", prompt: "select_account",
    }).toString();
    return u.toString();
  }
  const u = new URL("https://github.com/login/oauth/authorize");
  u.search = new URLSearchParams({
    client_id: c.id, redirect_uri: callbackUrl(a.origin, p), scope: "read:user user:email",
    state: a.state, code_challenge: a.challenge, code_challenge_method: "S256",
  }).toString();
  return u.toString();
}

export interface ProviderIdentity {
  provider: Provider;
  /** the provider's own stable id for the account (Google `sub`, GitHub numeric id) */
  subject: string;
  /** a VERIFIED address, lower-case — or null when the provider has none verified */
  email: string | null;
  name: string;
}

async function fetchJson(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> | unknown[] | null }> {
  // A provider that hangs must not hang the sign-in request with it.
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), redirect: "error" });
  let body: Record<string, unknown> | unknown[] | null = null;
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: res.status, body };
}

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** Trade the provider's one-time `code` for the identity behind it. Returns a short reason on failure. */
export async function identify(p: Provider, a: { origin: string; code: string; verifier: string }): Promise<ProviderIdentity | { error: string }> {
  if (p === "google" && googleViaFirebase()) return { error: "provider_off" };
  const c = creds(p);
  if (!c) return { error: "provider_off" };
  try {
    if (p === "google") {
      const tok = await fetchJson("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ code: a.code, client_id: c.id, client_secret: c.secret, redirect_uri: callbackUrl(a.origin, p), grant_type: "authorization_code", code_verifier: a.verifier }),
      });
      const access = str((tok.body as Record<string, unknown> | null)?.access_token);
      if (tok.status !== 200 || !access) return { error: "provider_exchange" };
      const info = await fetchJson("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${access}` } });
      const u = info.body as Record<string, unknown> | null;
      if (info.status !== 200 || !u || !str(u.sub)) return { error: "provider_profile" };
      const verified = u.email_verified === true || u.email_verified === "true";
      return { provider: p, subject: str(u.sub), email: verified && str(u.email) ? str(u.email).toLowerCase() : null, name: str(u.name) || str(u.email).split("@")[0] };
    }

    const tok = await fetchJson("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ code: a.code, client_id: c.id, client_secret: c.secret, redirect_uri: callbackUrl(a.origin, p), code_verifier: a.verifier }),
    });
    const access = str((tok.body as Record<string, unknown> | null)?.access_token);
    if (tok.status !== 200 || !access) return { error: "provider_exchange" };
    return githubIdentity(access);
  } catch {
    return { error: "provider_unreachable" };
  }
}

/** Read identity from GitHub itself for both direct OAuth and Firebase popup sign-ins. */
export async function githubIdentity(access: string): Promise<ProviderIdentity | { error: string }> {
  try {
    const gh = { authorization: `Bearer ${access}`, accept: "application/vnd.github+json", "user-agent": "phd-dashboard" };
    const me = await fetchJson("https://api.github.com/user", { headers: gh });
    const u = me.body as Record<string, unknown> | null;
    if (me.status !== 200 || !u || !str(u.id)) return { error: "provider_profile" };
    // The profile's `email` is whatever the person chose to SHOW and is not marked verified —
    // the emails endpoint is the one that says which address is primary and verified.
    const mails = await fetchJson("https://api.github.com/user/emails", { headers: gh });
    const list = Array.isArray(mails.body) ? (mails.body as Record<string, unknown>[]) : [];
    const best = list.find((m) => m.primary === true && m.verified === true) ?? list.find((m) => m.verified === true);
    return { provider: "github", subject: str(u.id), email: best && str(best.email) ? str(best.email).toLowerCase() : null, name: str(u.name) || str(u.login) };
  } catch {
    return { error: "provider_unreachable" };
  }
}
