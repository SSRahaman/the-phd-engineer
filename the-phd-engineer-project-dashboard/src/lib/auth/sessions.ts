import "server-only";
import { randomBytes } from "node:crypto";
import { getDocStore } from "../store";
import { isSafeDocKey, type DocRow } from "../store/docs";
import { SESSIONS } from "../store/collections";
import { publicId, sha256hex } from "./crypto";
import { clearCookieHeader, clientIp, cookieHeader, throttleAddress, userAgent } from "./http";
import { evictCredential } from "./credentialCache";
import { getSignInSettings, sessionLifetimeMs, sessionLimit } from "./signInSettings";

/**
 * Browser sessions — what the `phd_session` cookie points at.
 *
 * >>> The cookie holds 32 random bytes. The database holds only their SHA-256 (as the document
 * id), so someone who can read the database cannot sign in as anyone: there is no way back from
 * the hash to the cookie.
 * >>> A session lasts the workspace's sign-in lifetime (Access → Sign-in, 30 days unless the owner
 * changed it), counted from when it was MADE. The cookie's Max-Age and the stored `expiresAt` are
 * that same instant; `expireAt` is it again for Firestore's TTL sweep (the code still checks the
 * time itself, because the sweep can lag by a day). Using a session stamps `lastSeenAt` (at most
 * every ten minutes) and does not move the end: the browser's cookie would not move with it.
 * >>> RULE: a SHORTER lifetime applies to sessions already made — `findSession` also refuses one
 * whose `createdAt` is older than the lifetime now in force. A longer one does not lengthen them
 * (their cookies already say when they end).
 * >>> RULE: a new sign-in may end the person's OLDEST sessions — the least recently used — when the
 * workspace allows one browser at a time, or a set number (`trimSessions`). Never their device
 * tokens or API tokens: those are not browser sessions.
 */

export const SESSION_COOKIE = "phd_session";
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

/** Is this stored session still a way in, at `now`, under a lifetime of `lifetimeMs`? */
export function sessionLive(s: Pick<SessionDoc, "createdAt" | "expiresAt">, now: number, lifetimeMs: number): boolean {
  const at = new Date(now).toISOString();
  return s.expiresAt > at && Date.parse(s.createdAt) + lifetimeMs > now;
}

/**
 * Start a session for `userId`. Returns the `Set-Cookie` header to send, and how many of the
 * person's other sessions were ended to keep within the workspace's limit (`ended`) — the sign-in
 * says so, so nobody is signed out of another browser without being told why.
 */
export async function startSession(userId: string, req: Request): Promise<{ setCookie: string; sid: string; ended: number }> {
  const settings = await getSignInSettings();
  const lifetime = sessionLifetimeMs(settings);
  const value = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expires = new Date(now + lifetime).toISOString();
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
  const id = sessionIdFor(value);
  await (await getDocStore()).set(SESSIONS, id, { ...doc });
  // >>> AFTER the new row is written, so the new browser is never the one trimmed and two sign-ins
  // at once each see the other. Over-ending is the safe side of that race; a failure here fails the
  // sign-in (no cookie is sent, and the row left behind is never used, so it is the next one trimmed).
  const ended = await trimSessions(userId, id, sessionLimit(settings));
  return { setCookie: cookieHeader(req, SESSION_COOKIE, value, lifetime / 1000), sid: doc.sid, ended };
}

const TRIM_PAGE = 500;
const TRIM_MAX_PAGES = 200;

/**
 * Keep at most `limit` live sessions of `userId`, always keeping `keepId` (the one just made):
 * end the LEAST RECENTLY USED of the others. `limit` null = no limit. Returns how many were ended.
 * >>> Every row of the person is read first (pages of 500, by document id), then the doomed ones are
 * deleted: a capped read could miss live sessions past the cap and leave the person over the limit.
 * Expired rows are not counted (the sign-in's notice counts browsers that were really signed in)
 * and are left to the TTL sweep.
 * >>> "Oldest" means least recently used (`lastSeenAt`, then `createdAt`): the browser that was
 * just in use is the one the person is least surprised to keep.
 */
export async function trimSessions(userId: string, keepId: string, limit: number | null): Promise<number> {
  if (limit === null) return 0;
  const docs = await getDocStore();
  const now = Date.now();
  const lifetime = sessionLifetimeMs(await getSignInSettings());
  const live: Session[] = [];
  let afterId: string | undefined;
  for (let page = 0; page < TRIM_MAX_PAGES; page++) {
    const rows = await docs.query<SessionDoc>(SESSIONS, { where: [["userId", "==", userId]], limit: TRIM_PAGE, ...(afterId === undefined ? {} : { afterId }) });
    for (const r of rows) if (r.id !== keepId && sessionLive(r, now, lifetime)) live.push(r);
    if (rows.length < TRIM_PAGE) break;
    afterId = rows[rows.length - 1].id;
  }
  const over = live.length + 1 - Math.max(1, limit);
  if (over <= 0) return 0;
  live.sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt) || a.createdAt.localeCompare(b.createdAt));
  const doomed = live.slice(0, over);
  for (let i = 0; i < doomed.length; i += 25) {
    await Promise.all(doomed.slice(i, i + 25).map(async (s) => {
      await docs.delete(SESSIONS, s.id);
      evictCredential(`s:${s.id}`);
    }));
  }
  return doomed.length;
}

export function endSessionCookie(req: Request): string {
  return clearCookieHeader(req, SESSION_COOKIE);
}

export async function findSession(cookieValue: string): Promise<Session | null> {
  const s = await (await getDocStore()).get<SessionDoc>(SESSIONS, sessionIdFor(cookieValue));
  if (!s || !sessionLive(s, Date.now(), sessionLifetimeMs(await getSignInSettings()))) return null;
  return s;
}

/** Stamp "last seen". Called at most every ten minutes per session. The end does not move (see the top). */
export async function touchSession(id: string): Promise<void> {
  await (await getDocStore()).patch(SESSIONS, id, { lastSeenAt: new Date().toISOString() });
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
 * newest sign-ins), then shown most recently used first: past 200 sessions the ones left off are
 * the person's oldest sign-ins. Ending them does not depend on this list: `endAllSessions` reaches
 * every row. A session past a lifetime the owner has since shortened is left off too.
 * >>> RULE: Firestore serves this from the composite index sessions (userId, expiresAt desc),
 * declared in store/firestore/indexes.ts so the deploy creates it. Until it exists the adapter
 * answers from ALL the person's sessions in memory — same rows, but as many reads as sessions.
 */
export async function listSessions(userId: string, limit = SESSION_LIST_MAX): Promise<Session[]> {
  const now = Date.now();
  const lifetime = sessionLifetimeMs(await getSignInSettings());
  const rows = await (await getDocStore()).query<SessionDoc>(SESSIONS, {
    where: [["userId", "==", userId], ["expiresAt", ">", new Date(now).toISOString()]], orderBy: ["expiresAt", "desc"], limit,
  });
  return rows.filter((s) => sessionLive(s, now, lifetime)).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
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
  if (!isSafeDocKey(sid)) return false;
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
