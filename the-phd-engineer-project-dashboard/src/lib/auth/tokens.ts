import "server-only";
import { getDocStore } from "../store";
import type { DocRow } from "../store/docs";
import { TOKENS } from "../store/collections";
import { publicId, randomHex, sha256hex } from "./crypto";
import { evictCredential } from "./credentialCache";
import { expandScopes, type Scope } from "./principal";

/**
 * Bearer credentials: API keys a person creates in the Access page, the token a device gets from
 * `phd login`, and the access / refresh pair an OAuth client (an MCP client) is issued.
 *
 * >>> ONE collection for all four, because they are verified the same way (hash the presented
 * value, read that document) and listed / revoked from the same page.
 * >>> RULE: the raw value is returned ONCE, by `mintToken`, and never stored. The document id is
 * its SHA-256; `prefix` (the first 12 characters) is kept so a person can recognise a token in a
 * list without it being usable.
 * >>> RULE: a token is revoked by stamping `revokedAt`, not by deleting it — the row stays as the
 * record that it existed and when it stopped (and lets a re-used refresh token be recognised).
 */

export type TokenKind = "api" | "device" | "oauth_access" | "oauth_refresh";

export interface TokenDoc {
  /** public id — what the UI lists and revokes by */
  tid: string;
  kind: TokenKind;
  name: string;
  prefix: string;
  /** the person it acts for; null only for tokens made on an open local dashboard */
  userId: string | null;
  /** "read" | "read,write" | "read,write,admin" */
  scopes: string;
  deviceId: string | null;
  /** OAuth client that holds it */
  clientId: string | null;
  /** OAuth: every access/refresh token descended from one consent shares a family, so they can be revoked together */
  family: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  /** = expiresAt (+ a grace period), for Firestore's TTL sweep; absent on tokens that never expire */
  expireAt?: string;
  revokedAt: string | null;
  /** oauth_refresh only: true once it was exchanged for a new pair (presenting it again = theft signal) */
  rotated?: boolean;
}
export type Token = DocRow<TokenDoc>;

const PREFIX: Record<TokenKind, string> = { api: "phd_", device: "phd_dev_", oauth_access: "phd_at_", oauth_refresh: "phd_rt_" };

/** Lifetimes (ms). An API key lives until revoked unless the person asked for an expiry. */
export const DEVICE_TOKEN_MS = 365 * 86_400_000;
export const ACCESS_TOKEN_MS = 3_600_000;
export const REFRESH_TOKEN_MS = 60 * 86_400_000;

export function scopeString(scopes: readonly string[]): string {
  return expandScopes(scopes).join(",");
}
export function scopesOf(doc: Pick<TokenDoc, "scopes">): Scope[] {
  return expandScopes(String(doc.scopes || "").split(","));
}

/** The widest of the two that both allow — a token can never do more than its user can. */
export function capScopes(wanted: readonly string[], holder: readonly Scope[]): Scope[] {
  return expandScopes(wanted).filter((s) => holder.includes(s));
}

export interface MintInput {
  kind: TokenKind;
  name: string;
  userId: string | null;
  scopes: readonly string[];
  deviceId?: string | null;
  clientId?: string | null;
  family?: string | null;
  /** ms from now; null/undefined = never expires */
  ttlMs?: number | null;
}

export async function mintToken(input: MintInput): Promise<{ raw: string; token: Token }> {
  const raw = PREFIX[input.kind] + randomHex(24);
  const now = Date.now();
  const expiresAt = input.ttlMs ? new Date(now + input.ttlMs).toISOString() : null;
  const doc: TokenDoc = {
    tid: publicId("tok_", 12),
    kind: input.kind,
    name: (input.name || "Token").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || "Token",
    prefix: raw.slice(0, 12),
    userId: input.userId,
    scopes: scopeString(input.scopes),
    deviceId: input.deviceId ?? null,
    clientId: input.clientId ?? null,
    family: input.family ?? null,
    createdAt: new Date(now).toISOString(),
    lastUsedAt: null,
    expiresAt,
    revokedAt: null,
  };
  // Kept a week past expiry so "expired 2 days ago" can still be shown; then swept.
  if (expiresAt) doc.expireAt = new Date(now + (input.ttlMs as number) + 7 * 86_400_000).toISOString();
  const id = sha256hex(raw);
  await (await getDocStore()).set(TOKENS, id, { ...doc });
  return { raw, token: { ...doc, id } };
}

/** The stored token for a presented raw value — whatever its state. Callers decide what a revoked/expired one means. */
export async function findTokenByRaw(raw: string): Promise<Token | null> {
  if (!/^phd_[A-Za-z0-9_]{20,120}$/.test(raw)) return null; // not our shape: skip the database read
  return (await getDocStore()).get<TokenDoc>(TOKENS, sha256hex(raw));
}

export function tokenUsable(t: TokenDoc, now = new Date().toISOString()): boolean {
  return !t.revokedAt && (!t.expiresAt || t.expiresAt > now);
}

export async function touchToken(id: string): Promise<void> {
  await (await getDocStore()).patch(TOKENS, id, { lastUsedAt: new Date().toISOString() });
}

export async function findTokenByTid(tid: string): Promise<Token | null> {
  const rows = await (await getDocStore()).query<TokenDoc>(TOKENS, { where: [["tid", "==", tid]], limit: 1 });
  return rows[0] ?? null;
}

async function stampRevoked(tokens: Token[], extra: Record<string, unknown> = {}): Promise<number> {
  const docs = await getDocStore();
  const at = new Date().toISOString();
  let n = 0;
  for (const t of tokens) {
    if (t.revokedAt) continue;
    // Revoked rows are swept after 30 days — long enough to answer "what happened to that key?".
    await docs.patch(TOKENS, t.id, { revokedAt: at, expireAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), ...extra });
    evictCredential(`t:${t.id}`);
    n++;
  }
  return n;
}

export async function revokeToken(t: Token, extra: Record<string, unknown> = {}): Promise<void> {
  await stampRevoked([t], extra);
}

/** Revoke every live token where `field` equals `value` (a user's, a device's, an OAuth client's, a family). */
export async function revokeTokensWhere(field: "userId" | "deviceId" | "clientId" | "family", value: string, also?: (t: Token) => boolean): Promise<number> {
  const rows = await (await getDocStore()).query<TokenDoc>(TOKENS, { where: [[field, "==", value]], limit: 1000 });
  return stampRevoked(also ? rows.filter(also) : rows);
}

/** Live (not revoked, not expired) tokens. Refresh tokens are an implementation detail of an OAuth grant and are not listed. */
export async function listTokens(filter: { userId?: string | null; all?: boolean }): Promise<Token[]> {
  const docs = await getDocStore();
  const rows = filter.all
    ? await docs.query<TokenDoc>(TOKENS, { limit: 2000 })
    : await docs.query<TokenDoc>(TOKENS, { where: [["userId", "==", filter.userId ?? null]], limit: 1000 });
  const now = new Date().toISOString();
  return rows
    .filter((t) => t.kind !== "oauth_refresh" && tokenUsable(t, now))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface PublicToken {
  tid: string;
  kind: TokenKind | "legacy";
  name: string;
  prefix: string;
  scopes: Scope[];
  deviceId: string | null;
  clientId: string | null;
  userId: string | null;
  userName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  legacy?: boolean;
}

export function publicToken(t: Token, userName: string | null): PublicToken {
  return {
    tid: t.tid, kind: t.kind, name: t.name, prefix: t.prefix, scopes: scopesOf(t), deviceId: t.deviceId, clientId: t.clientId,
    userId: t.userId, userName, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, expiresAt: t.expiresAt,
  };
}
