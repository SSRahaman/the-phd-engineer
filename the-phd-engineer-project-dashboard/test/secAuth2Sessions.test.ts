import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

/*
  Ending sessions reaches EVERY session, and the Sessions list shows the ones in use.

  >>> WHY: successful sign-ins are not throttled, so someone who has the password can open
  hundreds of sessions. `endAllSessions` (sign out everywhere, a password change, turning a person
  off) read ONE page of 500 and stopped — the rest stayed signed in after the password changed.
  `listSessions` read 200 rows in document-id order (the hash of the cookie, which the holder
  knows) before dropping expired ones, so dead rows or a crowd of other sessions could hide the
  live, recently used one.

  Runs on the memory store, and on the Firestore emulator when FIRESTORE_EMULATOR_HOST is set.
*/

if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `a2s${Date.now().toString(36)}`;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_SECRET = "test-secret-for-sec-auth2-sessions";
process.env.PHD_AUTH = "required";

const { endAllSessions, findSession, listSessions, sessionIdFor, startSession } = await import("../src/lib/auth/sessions");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const sessionsRoute = await import("../src/app/api/access/sessions/route");
const { getDocStore, resetStores } = await import("../src/lib/store");
const { setMany } = await import("../src/lib/store/docs");
after(() => resetStores());

const SESSIONS = "sessions";
const SITE = "https://phd.example.com";
const hex = (s: string) => createHash("sha256").update(s).digest("hex");

/** A session row written directly (fast): `id` is chosen, so the test controls where it sorts. */
function row(userId: string, id: string, at: { lastSeenAt: string; expiresAt: string }) {
  return { id, data: { sid: `ses_${id.slice(0, 12)}`, userId, createdAt: at.lastSeenAt, lastSeenAt: at.lastSeenAt, expiresAt: at.expiresAt, expireAt: at.expiresAt, userAgent: null, ip: null } };
}
const cookieOf = (setCookie: string) => decodeURIComponent(setCookie.split(";")[0].slice("phd_session=".length));

test("ending every session reaches past the first page: 1,200 sessions, one kept", async () => {
  const docs = await getDocStore();
  const userId = "u_many_sessions";
  const req = new Request(`${SITE}/`);
  const kept = await startSession(userId, req);
  const keptId = sessionIdFor(cookieOf(kept.setCookie));
  // A few real ones (cookies known), the rest written in bulk.
  const real = await Promise.all(Array.from({ length: 5 }, () => startSession(userId, req)));
  const future = new Date(Date.now() + 86_400_000).toISOString();
  await setMany(docs, SESSIONS, Array.from({ length: 1200 }, (_, i) => row(userId, hex(`bulk-${i}`), { lastSeenAt: new Date().toISOString(), expiresAt: future })));

  const ended = await endAllSessions(userId, keptId);
  assert.equal(ended, 1205, "every session but the kept one is ended, however many pages that takes");
  const left = await docs.query(SESSIONS, { where: [["userId", "==", userId]] });
  assert.deepEqual(left.map((r) => r.id), [keptId], "only the browser that asked is still signed in");
  for (const r of real) assert.equal(await findSession(cookieOf(r.setCookie)), null);
  assert.ok(await findSession(cookieOf(kept.setCookie)), "the kept session still works");
});

test("the Sessions list shows live sessions, most recently used first, whatever sorts before them by id", async () => {
  const docs = await getDocStore();
  const userId = "u_list_sessions";
  const past = new Date(Date.now() - 60_000).toISOString();
  // 300 expired rows whose ids sort FIRST, then one live session whose id sorts LAST.
  await setMany(docs, SESSIONS, Array.from({ length: 300 }, (_, i) => row(userId, `0${hex(`dead-${i}`).slice(1)}`, { lastSeenAt: past, expiresAt: past })));
  const liveId = `f${hex("the-live-one").slice(1)}`;
  const now = new Date().toISOString();
  await docs.set(SESSIONS, liveId, row(userId, liveId, { lastSeenAt: now, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }).data);
  const listed = await listSessions(userId);
  assert.deepEqual(listed.map((s) => s.id), [liveId], "expired rows are not listed, and they cannot push the live one out");

  // 250 live sessions; the one used most recently sorts last by id.
  const other = "u_crowded";
  const old = (i: number) => ({ lastSeenAt: new Date(Date.now() - (i + 10) * 60_000).toISOString(), expiresAt: new Date(Date.now() + 20 * 86_400_000 - i * 60_000).toISOString() });
  await setMany(docs, SESSIONS, Array.from({ length: 250 }, (_, i) => row(other, `0${hex(`crowd-${i}`).slice(1)}`, old(i))));
  const newest = `f${hex("in-use-now").slice(1)}`;
  await docs.set(SESSIONS, newest, row(other, newest, { lastSeenAt: now, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }).data);
  const crowded = await listSessions(other);
  assert.equal(crowded.length, 200);
  assert.equal(crowded[0].id, newest, "the session in use right now heads the list");

  // The route says there are more than it shows.
  const who = signPrincipal({ kind: "user", userId: other, name: "Crowded", email: "crowded@example.com", role: "member", scopes: ["read", "write"], tokenId: null, deviceId: null });
  const r = await sessionsRoute.GET(new Request(`${SITE}/api/access/sessions`, { headers: { [PRINCIPAL_HEADER]: who } }));
  const body = await r.json() as { sessions: unknown[]; more: boolean };
  assert.equal(body.sessions.length, 200);
  assert.equal(body.more, true, "the page is told the list is not everything");
});
