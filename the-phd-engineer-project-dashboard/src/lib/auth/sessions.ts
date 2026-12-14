import "server-only";
import { randomBytes } from "node:crypto";
import { getDocStore } from "../store";
import type { DocRow } from "../store/docs";
import { SESSIONS } from "../store/collections";
import { publicId, sha256hex } from "./crypto";
import { clearCookieHeader, clientIp, cookieHeader, throttleAddress, userAgent } from "./http";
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
  /** the network it signed in from — `ip` as the throttles count it (an IPv6 /64); absent on sessions made before it was recorded */
  net?: string | null;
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
  doc.net = doc.ip ? throttleAddress(doc.ip) : null;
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

/** How many browsers the Sessions list shows at most. */
export const SESSION_LIST_MAX = 200;

/**
 * The person's live sessions, most recently used first.
 * >>> WHY filter and order IN the query: a capped query by user alone comes back in document-id
 * order — the SHA-256 of the cookie — so whoever holds many sessions decides which 200 are shown,
 * and can push the one they care about past the cap. Live rows only, newest expiry first (the
 * expiry slides with use, so that is "most recently used"), means the browsers in use now are the
 * ones on the page. Ending them does not depend on this list: `endAllSessions` reaches every row.
 * >>> RULE: Firestore serves this from the composite index sessions (userId, expiresAt desc),
 * declared in store/firestore/indexes.ts so the deploy creates it. Until it exists the adapter
 * answers from ALL the person's sessions in memory — same rows, but as many reads as sessions.
 */
export async function listSessions(userId: string, limit = SESSION_LIST_MAX): Promise<Session[]> {
  const now = new Date().toISOString();
  const rows = await (await getDocStore()).query<SessionDoc>(SESSIONS, {
    where: [["userId", "==", userId], ["expiresAt", ">", now]], orderBy: ["expiresAt", "desc"], limit,
  });
  return rows.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/** `signedInFrom` reads a network's sessions in pages of this many, and at most this many pages per field. */
const FROM_PAGE = 50;
const FROM_MAX_PAGES = 10;

/**
 * Did `userId` sign in from the network `ip` belongs to, in a session that is still live?
 * >>> WHY: the password ceiling per ACCOUNT can be held down by a stranger from a few addresses.
 * A network where the person signed in and is still signed in is theirs (home, office) — the
 * login route gives it its own small bucket instead, like a browser that carries the
 * known-browser marker. It also covers browsers from before that marker existed: every session
 * records its address.
 * >>> It is the network the session SIGNED IN from (`net`, `ip` are written once, at sign-in):
 * a laptop that signed in at home and is now used at the office does not make the office count.
 * The paused message says "a network where you signed in", not "where you are now".
 * >>> Equality filters only (no composite index): by `net` first, then by the exact `ip` for
 * sessions made before `net` was recorded. Rows come back in document-id order (the hash of the
 * cookie), not by expiry, so expired rows the TTL sweep has not removed yet can come first:
 * it pages on (`afterId`) until it finds a live one or the rows end, up to 500 per field.
 * >>> RULE: an address with no session costs the same one empty query per field, whoever the
 * user is — the login route relies on that to look the same for every email (see its RULE).
 */
export async function signedInFrom(userId: string, ip: string | null): Promise<boolean> {
  if (!ip) return false;
  const docs = await getDocStore();
  const now = new Date().toISOString();
  for (const [field, value] of [["net", throttleAddress(ip)], ["ip", ip]] as const) {
    let afterId: string | undefined;
    for (let page = 0; page < FROM_MAX_PAGES; page++) {
      const rows = await docs.query<SessionDoc>(SESSIONS, {
        where: [["userId", "==", userId], [field, "==", value]], limit: FROM_PAGE, ...(afterId === undefined ? {} : { afterId }),
      });
      if (rows.some((s) => s.expiresAt > now)) return true;
      if (rows.length < FROM_PAGE) break;
      afterId = rows[rows.length - 1].id;
    }
  }
  return false;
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

const END_PAGE = 500;
/** 200 pages of 500 = 100,000 sessions — far beyond any real person; a bound so a store that misbehaves cannot spin forever. */
const END_MAX_PAGES = 200;

/**
 * End every session of `userId`, optionally keeping one (the browser the request came from).
 * Used by "sign out everywhere", a password change and turning a person off.
 * >>> RULE: EVERY row, not one page. Successful sign-ins are not throttled, so someone who has
 * the password can open hundreds of sessions; a single capped read left the ones past the cap
 * signed in after the password changed (and turning the person back on revived them). Each pass
 * deletes what it read, so the next pass cannot see those rows again and the loop ends when a
 * page comes back short. The kept session is re-read on every pass; it is skipped, so a full
 * page always deletes at least `END_PAGE - 1` rows.
 */
export async function endAllSessions(userId: string, exceptId?: string | null): Promise<number> {
  const docs = await getDocStore();
  let n = 0;
  for (let page = 0; page < END_MAX_PAGES; page++) {
    const rows = await docs.query<SessionDoc>(SESSIONS, { where: [["userId", "==", userId]], limit: END_PAGE });
    const doomed = rows.filter((s) => !(exceptId && s.id === exceptId));
    // 25 at a time: one by one, a large count would take minutes on Firestore; all at once would flood it.
    for (let i = 0; i < doomed.length; i += 25) {
      await Promise.all(doomed.slice(i, i + 25).map(async (s) => {
        await docs.delete(SESSIONS, s.id);
        evictCredential(`s:${s.id}`);
      }));
    }
    n += doomed.length;
    if (rows.length < END_PAGE || doomed.length === 0) return n;
  }
  console.error(`[sessions] ended ${n} sessions of ${userId} and stopped after ${END_MAX_PAGES} pages — some may remain; run "sign out everywhere" again`);
  return n;
}
