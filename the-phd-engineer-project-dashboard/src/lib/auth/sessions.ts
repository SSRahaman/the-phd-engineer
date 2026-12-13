import "server-only";
import { randomBytes } from "node:crypto";
import { getDocStore } from "../store";
import type { DocRow } from "../store/docs";
import { SESSIONS } from "../store/collections";
import { publicId, sha256hex } from "./crypto";
import { clearCookieHeader, clientIp, cookieHeader, userAgent } from "./http";
import { evictCredential } from "./credentialCache";

/**
 * Browser sessions — what the `phd_session` cookie points at.
 *
 * >>> The cookie holds 32 random bytes. The database holds only their SHA-256 (as the document
 * id), so someone who can read the database cannot sign in as anyone: there is no way back from
 * the hash to the cookie.
 * >>> A session lasts 30 days from its last use (the authenticator slides `expiresAt` forward at
 * most every ten minutes). `expireAt` is the same instant for Firestore's TTL sweep; the code
 * still checks `expiresAt` itself, because the sweep can lag by a day.
 */

export const SESSION_COOKIE = "phd_session";
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 86_400_000;

export interface SessionDoc {
  /** public id — what the Access page shows and revokes by; never the cookie or its hash */
  sid: string;
  userId: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  expireAt: string;
  userAgent: string | null;
  ip: string | null;
}
export type Session = DocRow<SessionDoc>;

export function sessionIdFor(cookieValue: string): string {
  return sha256hex(cookieValue);
}

/** Start a session for `userId`. Returns the `Set-Cookie` header to send. */
export async function startSession(userId: string, req: Request): Promise<{ setCookie: string; sid: string }> {
  const value = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expires = new Date(now + SESSION_MS).toISOString();
  const doc: SessionDoc = {
    sid: publicId("ses_", 12),
    userId,
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt: expires,
    expireAt: expires,
    userAgent: userAgent(req),
    ip: clientIp(req),
  };
  await (await getDocStore()).set(SESSIONS, sessionIdFor(value), { ...doc });
  return { setCookie: cookieHeader(req, SESSION_COOKIE, value, SESSION_MS / 1000), sid: doc.sid };
}

export function endSessionCookie(req: Request): string {
  return clearCookieHeader(req, SESSION_COOKIE);
}

export async function findSession(cookieValue: string): Promise<Session | null> {
  const s = await (await getDocStore()).get<SessionDoc>(SESSIONS, sessionIdFor(cookieValue));
  if (!s || s.expiresAt <= new Date().toISOString()) return null;
  return s;
}

/** Slide the expiry forward and stamp "last seen". Called at most every ten minutes per session. */
export async function touchSession(id: string): Promise<void> {
  const now = Date.now();
  const expires = new Date(now + SESSION_MS).toISOString();
  await (await getDocStore()).patch(SESSIONS, id, { lastSeenAt: new Date(now).toISOString(), expiresAt: expires, expireAt: expires });
}

export async function endSession(cookieValue: string): Promise<void> {
  const id = sessionIdFor(cookieValue);
  await (await getDocStore()).delete(SESSIONS, id);
  evictCredential(`s:${id}`);
}

export async function listSessions(userId: string): Promise<Session[]> {
  const now = new Date().toISOString();
  const rows = await (await getDocStore()).query<SessionDoc>(SESSIONS, { where: [["userId", "==", userId]], limit: 200 });
  return rows.filter((s) => s.expiresAt > now).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/** End one session of `userId` by its public id. */
export async function endSessionBySid(userId: string, sid: string): Promise<boolean> {
  const docs = await getDocStore();
  const rows = await docs.query<SessionDoc>(SESSIONS, { where: [["userId", "==", userId], ["sid", "==", sid]], limit: 1 });
  if (!rows[0]) return false;
  await docs.delete(SESSIONS, rows[0].id);
  evictCredential(`s:${rows[0].id}`);
  return true;
}

/** End every session of `userId`, optionally keeping one (the browser the request came from). */
export async function endAllSessions(userId: string, exceptId?: string | null): Promise<number> {
  const docs = await getDocStore();
  const rows = await docs.query<SessionDoc>(SESSIONS, { where: [["userId", "==", userId]], limit: 500 });
  let n = 0;
  for (const s of rows) {
    if (exceptId && s.id === exceptId) continue;
    await docs.delete(SESSIONS, s.id);
    evictCredential(`s:${s.id}`);
    n++;
  }
  return n;
}
