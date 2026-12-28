import "server-only";
import { getDocStore } from "../store";
import { isSafeDocKey, type DocRow } from "../store/docs";
import { DEVICE_CODES, OAUTH_CLIENTS, OAUTH_CODES, TOKENS } from "../store/collections";
import { audit, countAttempt, retryAfter } from "./audit";
import { newUserCode, normalizeUserCode, pkceChallenge, publicId, randomHex, safeEqual, sha256hex } from "./crypto";
import { expandScopes, type Principal, type Scope } from "./principal";
import { storable } from "../search/text";
import {
  ACCESS_TOKEN_MS, DEVICE_TOKEN_MS, REFRESH_TOKEN_MS, capScopes, findTokenByRaw, liveTokens, mintToken, revokeToken, revokeTokensWhere, scopesOf,
  tokenUsable,
} from "./tokens";
import { getUser, scopesForRole } from "./users";

/**
 * The OAuth 2.1 authorization server — how a PROGRAM gets a token without anyone copying one.
 *
 * Two clients use it:
 *   - an MCP client (Claude Code, Claude on the web): discovers this server from
 *     `/.well-known/*`, registers itself (RFC 7591), sends the person to `/oauth/authorize`,
 *     and trades the code (+ PKCE) for an access + refresh token.
 *   - the `phd` CLI: the device flow (RFC 8628) — it shows a short code, the person approves it
 *     at `/activate` in a browser they are already signed in to, and the CLI's poll returns a
 *     device token.
 *
 * >>> Every client is PUBLIC (no client secret): a CLI or a desktop app cannot keep one. What
 * protects the code exchange is PKCE (S256, required) and exact redirect-URI matching.
 * >>> RULE: nothing here trusts a client's description of itself. `client_name` is shown to the
 * person as a claim ("… says it is …") next to the redirect host, which is the fact.
 * >>> RULE: codes, device codes and refresh tokens are single-use, and the single use is enforced
 * with the store's atomic `increment`, not read-then-write — two simultaneous redemptions cannot
 * both succeed.
 */

export const OAUTH_SCOPES: readonly Scope[] = ["read", "write"];
const CODE_TTL_MS = 120_000;
const DEVICE_TTL_SEC = 900;
const DEVICE_INTERVAL_SEC = 5;
/** Refreshes one grant may make per hour. A client refreshes about once an hour (that is how long an access token lives). */
const REFRESH_PER_HOUR = 30;

/* ── clients ──────────────────────────────────────────────────────────────────────────── */

export interface OAuthClientDoc {
  name: string;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
  createdIp: string | null;
}
export type OAuthClient = DocRow<OAuthClientDoc>;

function isLoopback(u: URL): boolean {
  return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
}

/**
 * Why a redirect URI is refused, or null when it is acceptable.
 * >>> https anywhere, or plain http ONLY to this machine's loopback (a CLI's temporary listener).
 * Anything else would deliver the authorization code over a channel someone else can read.
 */
export function redirectUriProblem(uri: string): string | null {
  let u: URL;
  try { u = new URL(uri); } catch { return "not a URL"; }
  if (u.hash) return "must not contain a fragment";
  if (u.username || u.password) return "must not contain credentials";
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:" && isLoopback(u)) return null;
  return "must be https, or http on localhost / 127.0.0.1";
}

/**
 * Is `uri` one this client registered?
 * >>> Exact string match — except the PORT of a loopback redirect, which a native app picks at
 * run time (RFC 8252 §7.3). Path, host and scheme must still match.
 */
export function redirectAllowed(client: Pick<OAuthClientDoc, "redirectUris">, uri: string): boolean {
  if (client.redirectUris.includes(uri)) return true;
  let given: URL;
  try { given = new URL(uri); } catch { return false; }
  if (given.protocol !== "http:" || !isLoopback(given) || given.hash) return false;
  return client.redirectUris.some((r) => {
    try {
      const reg = new URL(r);
      return reg.protocol === "http:" && isLoopback(reg) && reg.hostname === given.hostname && reg.pathname === given.pathname && reg.search === given.search;
    } catch { return false; }
  });
}

export async function registerClient(input: { name?: unknown; redirectUris?: unknown; ip: string | null }): Promise<{ client: OAuthClient } | { error: string; description: string }> {
  const uris = Array.isArray(input.redirectUris) ? input.redirectUris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10) return { error: "invalid_redirect_uri", description: "redirect_uris must list 1 to 10 URIs" };
  for (const u of uris) {
    const why = u.length > 2000 ? "too long" : redirectUriProblem(u);
    if (why) return { error: "invalid_redirect_uri", description: `${u.slice(0, 200)}: ${why}` };
  }
  const name = storable((typeof input.name === "string" ? input.name : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim(), 80) || "Unnamed app";
  const doc: OAuthClientDoc = { name, redirectUris: uris, createdAt: new Date().toISOString(), lastUsedAt: null, createdIp: input.ip };
  const id = publicId("phdc_", 20);
  await (await getDocStore()).set(OAUTH_CLIENTS, id, { ...doc });
  return { client: { ...doc, id } };
}

export async function getClient(id: string): Promise<OAuthClient | null> {
  if (!/^phdc_[a-z0-9]{8,40}$/.test(id)) return null;
  return (await getDocStore()).get<OAuthClientDoc>(OAUTH_CLIENTS, id);
}

/** Words that programs send by themselves: those of OpenID, and one that claude.ai is reported to send. They ask for nothing that this server has. */
const NO_PERMISSION = ["openid", "profile", "email", "offline_access", "claudeai"];
const UNKNOWN_SCOPE = "The app asked for a permission that this dashboard does not have. It can ask for read or write.";

/**
 * "read write" → the scopes this server issues. Nothing asked = read + write. Unknown words beside a known one are dropped.
 * Null: something was asked for, and no word of it is known. That is `invalid_scope` (RFC 6749).
 * >>> RULE: nobody gets more than they asked for. "readonly", "READ" and a list counted as nothing asked, and a program that
 * wanted to read could write (#card1797).
 */
export function parseScope(scope: unknown): Scope[] | null {
  if (scope != null && typeof scope !== "string") return null;
  const words = (scope ?? "").split(/[\s,]+/).filter((w) => w && !NO_PERMISSION.includes(w));
  const asked = OAUTH_SCOPES.filter((s) => words.includes(s));
  if (words.length && !asked.length) return null;
  return !words.length || asked.includes("write") ? ["read", "write"] : ["read"];
}

/* ── authorization code + PKCE ────────────────────────────────────────────────────────── */

export interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  /** what the consent page shows as the fact about where the code goes */
  redirectHost: string;
  scope: Scope[];
  state: string | null;
  challenge: string;
  resource: string | null;
}

export type AuthorizeCheck =
  | { ok: true; request: AuthorizeRequest }
  /** `redirect` set → send the browser there (the error belongs to the client). Unset → show `message` to the person and go nowhere. */
  | { ok: false; message: string; redirect?: string };

function withParams(uri: string, params: Record<string, string | null>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * Validate the query of `/oauth/authorize`.
 * >>> RULE (RFC 6749 §4.1.2.1): when the client id or the redirect URI is wrong, the person is
 * shown an error and NOT redirected — sending them (and an error) to an unverified address is
 * exactly what an attacker registering a look-alike client wants.
 */
export async function readAuthorizeRequest(q: Record<string, string | undefined>): Promise<AuthorizeCheck> {
  const client = q.client_id ? await getClient(q.client_id) : null;
  if (!client) return { ok: false, message: "This app is not registered with this dashboard. Start the connection again from the app." };
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!redirectUri || !redirectAllowed(client, redirectUri)) {
    return { ok: false, message: "The app asked to be sent somewhere it did not register. Nothing was shared." };
  }
  const state = q.state ? q.state.slice(0, 2000) : null;
  const back = (error: string, description: string): AuthorizeCheck => ({ ok: false, message: description, redirect: withParams(redirectUri, { error, error_description: description, state }) });
  if (q.response_type !== "code") return back("unsupported_response_type", "Only the authorization-code flow is supported.");
  if (!q.code_challenge || (q.code_challenge_method ?? "plain") !== "S256") return back("invalid_request", "PKCE with S256 is required.");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(q.code_challenge)) return back("invalid_request", "The PKCE challenge is malformed.");
  const scope = parseScope(q.scope);
  if (!scope) return back("invalid_scope", UNKNOWN_SCOPE);
  return {
    ok: true,
    request: {
      clientId: client.id, clientName: client.name, redirectUri, redirectHost: new URL(redirectUri).host,
      scope, state, challenge: q.code_challenge, resource: q.resource ? q.resource.slice(0, 500) : null,
    },
  };
}

interface CodeDoc {
  clientId: string; userId: string | null; redirectUri: string; scope: string; challenge: string; resource: string | null;
  createdAt: string; expiresAt: string; expireAt: string; uses: number; family: string | null;
}

/** The person answered the consent screen. Returns where to send the browser. */
export async function decideAuthorize(request: AuthorizeRequest, who: Principal, approve: boolean): Promise<string> {
  if (!approve) return withParams(request.redirectUri, { error: "access_denied", error_description: "The request was declined.", state: request.state });
  const code = randomHex(32);
  const now = Date.now();
  const expires = new Date(now + CODE_TTL_MS).toISOString();
  const doc: CodeDoc = {
    clientId: request.clientId, userId: who.userId, redirectUri: request.redirectUri,
    scope: capScopes(request.scope, who.scopes).join(" "), challenge: request.challenge, resource: request.resource,
    createdAt: new Date(now).toISOString(), expiresAt: expires, expireAt: new Date(now + 3_600_000).toISOString(), uses: 0, family: null,
  };
  await (await getDocStore()).set(OAUTH_CODES, sha256hex(code), { ...doc });
  audit("oauth.consent", { actor: who.name, userId: who.userId, detail: `${request.clientName} → ${request.redirectHost} (${doc.scope})` });
  return withParams(request.redirectUri, { code, state: request.state });
}

/* ── token endpoint ───────────────────────────────────────────────────────────────────── */

export type TokenResult =
  | { status: 200; body: Record<string, unknown> }
  | { status: 400; body: { error: string; error_description?: string } }
  | { status: 429; body: { error: string; error_description?: string }; retryAfter: number };

const oauthError = (error: string, error_description?: string): TokenResult => ({ status: 400, body: error_description ? { error, error_description } : { error } });

/** The person a grant acts for must still exist and be allowed in; returns the scopes they may delegate. */
async function holderScopes(userId: string | null): Promise<Scope[] | null> {
  if (!userId) return ["read", "write"]; // an open local dashboard has no users
  const u = await getUser(userId);
  return u && !u.disabled ? scopesForRole(u.role) : null;
}

async function issuePair(a: { clientId: string; clientName: string; userId: string | null; scopes: Scope[]; family: string }): Promise<Record<string, unknown>> {
  const access = await mintToken({ kind: "oauth_access", name: a.clientName, userId: a.userId, scopes: a.scopes, clientId: a.clientId, family: a.family, ttlMs: ACCESS_TOKEN_MS });
  const refresh = await mintToken({ kind: "oauth_refresh", name: a.clientName, userId: a.userId, scopes: a.scopes, clientId: a.clientId, family: a.family, ttlMs: REFRESH_TOKEN_MS });
  (await getDocStore()).patch(OAUTH_CLIENTS, a.clientId, { lastUsedAt: new Date().toISOString() }).catch(() => {});
  return { access_token: access.raw, token_type: "Bearer", expires_in: Math.floor(ACCESS_TOKEN_MS / 1000), refresh_token: refresh.raw, scope: a.scopes.join(" ") };
}

/*
  >>> WHY look again AFTER issuing (the re-use race): two parties present the same single-use
  credential at the same moment. The atomic `uses` counter picks one winner; the loser revokes the
  family. But the loser's revocation can run BEFORE the winner has written its new pair — and then
  the new pair, minted into a family that was just declared stolen, survives. Theft detection
  would fail exactly when a thief's refresh races the victim's.
  The winner therefore reads the counter again once its pair is WRITTEN:
    - it is above 1 → the other presentation already happened: revoke the family (the new pair
      included) and answer as for a re-used credential;
    - it is still 1 → any later presentation increments it afterwards, and its revocation query
      runs after the new pair exists, so it finds and revokes it.
  Either way both parties end up with nothing, which is the point of re-use detection.
*/
async function presentedAgain(coll: string, id: string): Promise<boolean> {
  const again = await (await getDocStore()).get<{ uses?: unknown }>(coll, id);
  return Number(again?.uses) > 1;
}

async function grantCode(p: Record<string, string>): Promise<TokenResult> {
  const docs = await getDocStore();
  const id = p.code ? sha256hex(p.code) : "";
  const code = id ? await docs.get<CodeDoc>(OAUTH_CODES, id) : null;
  if (!code) return oauthError("invalid_grant", "unknown authorization code");
  // Single use, atomically. A second redemption means the code leaked: everything the first one
  // produced is revoked (RFC 6749 §4.1.2), so the thief and the victim both end up with nothing.
  const uses = await docs.increment(OAUTH_CODES, id, "uses", 1);
  if (uses > 1) {
    const again = await docs.get<CodeDoc>(OAUTH_CODES, id);
    if (again?.family) await revokeTokensWhere("family", again.family);
    return oauthError("invalid_grant", "authorization code already used");
  }
  if (code.expiresAt <= new Date().toISOString()) return oauthError("invalid_grant", "authorization code expired");
  if (!p.client_id || p.client_id !== code.clientId) return oauthError("invalid_grant", "client mismatch");
  if (!p.redirect_uri || p.redirect_uri !== code.redirectUri) return oauthError("invalid_grant", "redirect_uri mismatch");
  if (!p.code_verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier) || !safeEqual(pkceChallenge(p.code_verifier), code.challenge)) {
    return oauthError("invalid_grant", "PKCE verification failed");
  }
  const client = await getClient(code.clientId);
  const holder = await holderScopes(code.userId);
  if (!client || !holder) return oauthError("invalid_grant", "the grant is no longer valid");
  const family = publicId("fam_", 16);
  await docs.patch(OAUTH_CODES, id, { family });
  const scopes = capScopes(code.scope.split(" "), holder);
  const body = await issuePair({ clientId: client.id, clientName: client.name, userId: code.userId, scopes, family });
  if (await presentedAgain(OAUTH_CODES, id)) {
    await revokeTokensWhere("family", family);
    return oauthError("invalid_grant", "authorization code already used");
  }
  return { status: 200, body };
}

async function grantRefresh(p: Record<string, string>): Promise<TokenResult> {
  // Before the token is looked at: its single use is not spent, and the client can ask again with the same one.
  const asked = parseScope(p.scope);
  if (!asked) return oauthError("invalid_scope", `${UNKNOWN_SCOPE} Nothing was done.`);
  const docs = await getDocStore();
  const t = p.refresh_token ? await findTokenByRaw(p.refresh_token) : null;
  if (!t || t.kind !== "oauth_refresh" || !t.clientId || !t.family) return oauthError("invalid_grant", "unknown refresh token");
  if (p.client_id && p.client_id !== t.clientId) return oauthError("invalid_grant", "client mismatch");
  /*
    >>> Throttled per grant, BEFORE the single use below is spent: a throttled client keeps a
    refresh token that still works once the hour is over. Every refresh leaves two rows behind for
    30 days, so an unthrottled holder could grow its grant without bound. A token already rotated
    skips this and goes straight to re-use detection — a theft signal is never delayed.
  */
  if (!t.rotated && (await countAttempt(`refresh:${t.family}`, 3600)) > REFRESH_PER_HOUR) {
    return { status: 429, body: { error: "slow_down", error_description: "too many refreshes for this grant — try again later" }, retryAfter: retryAfter(3600) };
  }
  // Rotation with re-use detection: each refresh token works once. `increment` makes "once"
  // atomic; a second presentation — by anyone — means two parties hold the same token, so the
  // whole family is revoked and the real client simply signs in again.
  const uses = await docs.increment(TOKENS, t.id, "uses", 1);
  if (uses > 1 || t.rotated) {
    await revokeTokensWhere("family", t.family);
    audit("oauth.refresh_reuse", { userId: t.userId, detail: `${t.name}: a used refresh token was presented again — the grant was revoked` });
    return oauthError("invalid_grant", "refresh token already used");
  }
  if (!tokenUsable(t)) return oauthError("invalid_grant", "refresh token expired or revoked");
  const client = await getClient(t.clientId);
  const holder = await holderScopes(t.userId);
  if (!client || !holder) {
    await revokeTokensWhere("family", t.family);
    return oauthError("invalid_grant", "the grant is no longer valid");
  }
  await revokeToken(t, { rotated: true });
  // The previous access token of this family dies with the refresh token that came with it.
  await revokeTokensWhere("family", t.family, { kind: "oauth_access" });
  const scopes = capScopes(asked, capScopes(scopesOf(t), holder)); // a refresh may narrow, never widen
  const body = await issuePair({ clientId: client.id, clientName: client.name, userId: t.userId, scopes, family: t.family });
  if (await presentedAgain(TOKENS, t.id)) {
    await revokeTokensWhere("family", t.family);
    return oauthError("invalid_grant", "refresh token already used");
  }
  return { status: 200, body };
}

/* ── device flow (the CLI) ────────────────────────────────────────────────────────────── */

interface DeviceCodeDoc {
  userCode: string;
  clientName: string;
  scope: string;
  status: "pending" | "approved" | "denied";
  userId: string | null;
  /** what the approver named this device; falls back to clientName */
  deviceName: string | null;
  approved: boolean;
  createdAt: string;
  expiresAt: string;
  expireAt: string;
  lastPollAt: string | null;
  ip: string | null;
  redeemed: number;
}

/** What the program needs to go on, or `error` as RFC 6749 names it. */
export async function startDeviceFlow(input: { clientName?: unknown; scope?: unknown; origin: string; ip: string | null }): Promise<Record<string, unknown>> {
  const scope = parseScope(input.scope);
  if (!scope) return { error: "invalid_scope", error_description: `${UNKNOWN_SCOPE} Nothing was done.` };
  const docs = await getDocStore();
  const deviceCode = randomHex(32);
  let userCode = newUserCode();
  for (let i = 0; i < 5; i++) {
    const clash = await docs.query(DEVICE_CODES, { where: [["userCode", "==", userCode]], limit: 1 });
    if (!clash.length) break;
    userCode = newUserCode();
  }
  const now = Date.now();
  const expires = new Date(now + DEVICE_TTL_SEC * 1000).toISOString();
  const doc: DeviceCodeDoc = {
    userCode,
    clientName: storable((typeof input.clientName === "string" ? input.clientName : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim(), 80) || "phd CLI",
    scope: scope.join(" "),
    status: "pending", userId: null, deviceName: null, approved: false,
    createdAt: new Date(now).toISOString(), expiresAt: expires, expireAt: new Date(now + 3_600_000).toISOString(), lastPollAt: null, ip: input.ip, redeemed: 0,
  };
  await docs.set(DEVICE_CODES, sha256hex(deviceCode), { ...doc });
  return {
    device_code: deviceCode, user_code: userCode,
    verification_uri: `${input.origin}/activate`,
    verification_uri_complete: `${input.origin}/activate?code=${encodeURIComponent(userCode)}`,
    expires_in: DEVICE_TTL_SEC, interval: DEVICE_INTERVAL_SEC,
  };
}

export interface DeviceRequestView { userCode: string; clientName: string; scope: Scope[]; createdAt: string; ip: string | null }

async function pendingByUserCode(input: string): Promise<DocRow<DeviceCodeDoc> | null> {
  const userCode = normalizeUserCode(input);
  if (!userCode) return null;
  const rows = await (await getDocStore()).query<DeviceCodeDoc>(DEVICE_CODES, { where: [["userCode", "==", userCode]], limit: 5 });
  const now = new Date().toISOString();
  return rows.find((r) => r.status === "pending" && r.expiresAt > now) ?? null;
}

/** What the /activate page shows before the person decides. null = no such (live) code. */
export async function describeDeviceRequest(userCode: string): Promise<DeviceRequestView | null> {
  const r = await pendingByUserCode(userCode);
  return r ? { userCode: r.userCode, clientName: r.clientName, scope: expandScopes(r.scope.split(" ")), createdAt: r.createdAt, ip: r.ip } : null;
}

/**
 * Record the person's answer to a pending code. false = no such (live, pending) code.
 * >>> RULE: every approval becomes a device token that lives a year. The caller bounds approvals
 * per person (api/access/device/decision: 20 an hour, 100 working device tokens); any other
 * caller must do the same.
 */
export async function decideDevice(userCode: string, who: Principal, approve: boolean, name?: unknown): Promise<boolean> {
  const r = await pendingByUserCode(userCode);
  if (!r) return false;
  const deviceName = [...(typeof name === "string" ? name : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, 80).join("") || null;
  await (await getDocStore()).patch(DEVICE_CODES, r.id, { status: approve ? "approved" : "denied", approved: approve, userId: who.userId, deviceName });
  audit(approve ? "device.approve" : "device.deny", { actor: who.name, userId: who.userId, detail: deviceName || r.clientName });
  return true;
}

async function grantDevice(p: Record<string, string>): Promise<TokenResult> {
  const docs = await getDocStore();
  const id = p.device_code ? sha256hex(p.device_code) : "";
  const r = id ? await docs.get<DeviceCodeDoc>(DEVICE_CODES, id) : null;
  if (!r) return oauthError("invalid_grant", "unknown device code");
  const now = Date.now();
  if (r.expiresAt <= new Date(now).toISOString()) return oauthError("expired_token", "the code expired — run `phd login` again");
  if (r.status === "denied") { await docs.delete(DEVICE_CODES, id); return oauthError("access_denied", "the request was declined"); }
  if (r.status !== "approved") {
    // RFC 8628 §3.5: a client polling faster than `interval` is told to slow down. One second of
    // grace, so ordinary timer jitter is not punished.
    const tooFast = r.lastPollAt !== null && now - Date.parse(r.lastPollAt) < (DEVICE_INTERVAL_SEC - 1) * 1000;
    await docs.patch(DEVICE_CODES, id, { lastPollAt: new Date(now).toISOString() });
    return oauthError(tooFast ? "slow_down" : "authorization_pending");
  }
  if ((await docs.increment(DEVICE_CODES, id, "redeemed", 1)) > 1) return oauthError("invalid_grant", "device code already used");
  const holder = await holderScopes(r.userId);
  if (!holder) { await docs.delete(DEVICE_CODES, id); return oauthError("access_denied", "the approving account is no longer active"); }
  const scopes = capScopes(r.scope.split(" "), holder);
  const { raw } = await mintToken({ kind: "device", name: r.deviceName || r.clientName, userId: r.userId, scopes, ttlMs: DEVICE_TOKEN_MS });
  await docs.delete(DEVICE_CODES, id);
  // `device_name` is what the approver typed on the confirmation page, if anything — the agent
  // registers the computer under it, so Access and Devices show the name the person chose.
  return { status: 200, body: { access_token: raw, token_type: "Bearer", expires_in: Math.floor(DEVICE_TOKEN_MS / 1000), scope: scopes.join(" "), ...(r.deviceName ? { device_name: r.deviceName } : {}) } };
}

export async function grantToken(p: Record<string, string>): Promise<TokenResult> {
  switch (p.grant_type) {
    case "authorization_code": return grantCode(p);
    case "refresh_token": return grantRefresh(p);
    case "urn:ietf:params:oauth:grant-type:device_code": return grantDevice(p);
    default: return oauthError("unsupported_grant_type");
  }
}

/** RFC 7009. Revoking a refresh token ends its whole grant; an unknown token is not an error. */
export async function revokePresented(raw: string): Promise<void> {
  const t = await findTokenByRaw(raw);
  if (!t || t.kind === "api") return; // API keys are managed by a person in the Access page, not by whoever holds one
  await revokeToken(t);
  if (t.family) await revokeTokensWhere("family", t.family);
}

/* ── the Access page: apps connected by OAuth ─────────────────────────────────────────── */

export interface ConnectedClient { clientId: string; name: string; redirectHosts: string[]; createdAt: string; lastUsedAt: string | null; tokens: number; userIds: string[] }

/** OAuth clients that currently hold a live grant — `userId` set → only that person's. */
export async function listConnectedClients(filter: { userId?: string | null; all?: boolean }): Promise<ConnectedClient[]> {
  return (await listConnectedClientsComplete(filter)).clients;
}

/**
 * The same, and whether every live grant was read (`complete`).
 * >>> Live refresh tokens only, read to the end (`liveTokens`): rotated ones are stamped revoked,
 * and no person's many grants can push another app out of the owner's "everyone" view.
 */
export async function listConnectedClientsComplete(filter: { userId?: string | null; all?: boolean }): Promise<{ clients: ConnectedClient[]; complete: boolean }> {
  const { rows, complete } = await liveTokens(filter.all
    ? [["kind", "==", "oauth_refresh"]]
    : [["userId", "==", filter.userId ?? null], ["kind", "==", "oauth_refresh"]]);
  const now = new Date().toISOString();
  const by = new Map<string, { tokens: number; users: Set<string> }>();
  for (const t of rows) {
    if (!t.clientId || !tokenUsable(t, now)) continue;
    const e = by.get(t.clientId) ?? { tokens: 0, users: new Set<string>() };
    e.tokens++;
    if (t.userId) e.users.add(t.userId);
    by.set(t.clientId, e);
  }
  const out: ConnectedClient[] = [];
  for (const [clientId, e] of by) {
    const c = await getClient(clientId);
    if (!c) continue;
    const hosts = [...new Set(c.redirectUris.map((u) => { try { return new URL(u).host; } catch { return ""; } }).filter(Boolean))];
    out.push({ clientId, name: c.name, redirectHosts: hosts, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt, tokens: e.tokens, userIds: [...e.users] });
  }
  return { clients: out.sort((a, b) => (b.lastUsedAt ?? b.createdAt).localeCompare(a.lastUsedAt ?? a.createdAt)), complete };
}

/** Disconnect an app: revoke every live token it holds — everyone's (`userId` undefined) or one person's. */
export async function disconnectClient(clientId: string, userId?: string | null): Promise<number> {
  if (!isSafeDocKey(clientId)) return 0;
  return revokeTokensWhere("clientId", clientId, userId === undefined ? {} : { userId });
}
