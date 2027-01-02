/**
 * `GET /api/claude/sessions`, as the Sessions page and `phd sessions` ask it: only some by their ids, those with a star however old they are,
 * and when a name was given (#card2194, #card2196). And the title of a conversation that comes in pieces (#card2197). On both kinds of database.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
delete process.env.PHD_TEST_DB_BACKEND; // it goes through two databases itself
Object.assign(process.env, { PHD_MODE: "local", PHD_AUTH: "required", PHD_SECRET: "test-secret-for-the-session-list" });
const { standInForFirestore } = await import("./firestoreStandIn");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { CLAUDE_SESSIONS } = await import("../src/lib/store/collections");
const { localPrincipal, PRINCIPAL_HEADER, signPrincipal } = await import("../src/lib/auth/principal");
const { registerDevice } = await import("../src/lib/devices");
const { applySync } = await import("../src/lib/claude/sync");
const { getSession, MOST_BY_ID } = await import("../src/lib/claude/sessions");
const list = await import("../src/app/api/claude/sessions/route"), one = await import("../src/app/api/claude/sessions/[id]/route");
after(() => resetStores());

const id = (n: number) => `0a1b2c3d-1111-4222-8333-${String(n).padStart(12, "0")}`, at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, 0) - n * 60_000).toISOString();
const headers = { [PRINCIPAL_HEADER]: signPrincipal(localPrincipal()) };
const ask = async (query: string) => {
  const r = await list.GET(new Request(`http://x/api/claude/sessions?${query}`, { headers }));
  assert.equal(r.status, 200, query);
  return (await r.json() as { sessions: { id: string; name: string | null; starred: boolean; markedAt?: string }[] }).sessions;
};
const ids = async (query: string) => (await ask(query)).map((s) => s.id);
const patch = (n: number, body: object) => one.PATCH(new Request("http://x", { method: "PATCH", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id: id(n) }) });

for (const backend of ["memory", "firestore"] as const) test(`sessions by id, with a star and by the beginning of the id: ${backend}`, async () => {
  process.env.PHD_DB_BACKEND = backend;
  await resetStores(); resetConfigCache();
  if (backend === "firestore") standInForFirestore();
  const docs = await getDocStore();
  const row = (n: number) => ({ projectId: n % 2 ? "p1" : "p2", deviceId: "laptop-0001", deviceName: "Laptop", devices: [], cwd: `/Users/ada/site-${n}`, gitBranch: "main", title: `Talk ${n}`, model: null, startedAt: at(n), lastActivityAt: at(n), status: "ended", turnCount: 1, lineCount: 1, byteCount: 10, parts: 1 });
  await Promise.all(Array.from({ length: 130 }, (_, n) => docs.set(CLAUDE_SESSIONS, id(n), row(n))));

  assert.equal((await ids("")).length, 100);
  assert.deepEqual(await ids(`ids=${id(120)},${id(3)},${id(3)},${id(999)},__x__,a/b,,`), [id(3), id(120)], "the newest first, each once, and what is not there is left out");
  assert.deepEqual(await ids("ids="), [], "none is not all");
  assert.deepEqual(await ids(`ids=${Array.from({ length: MOST_BY_ID + 5 }, (_, n) => id(n)).join(",")}`).then((l) => l.length), 130);

  assert.equal((await patch(120, { starred: true })).status, 200);
  assert.equal((await patch(3, { name: "Price table" })).status, 200);
  assert.deepEqual(await ids("starred=1"), [id(120)], "older than the 100 that the list goes back");
  assert.deepEqual([await ids("starred=1&project=p1"), await ids("starred=1&project=p2"), await ids("starred=1&q=nothing")], [[], [id(120)], []]);
  assert.deepEqual(await ids(`q=${id(7).toUpperCase()}`), [id(7)]);
  assert.deepEqual(await ids(`q=1111-4222`), [], "only the beginning of an id");

  const [named] = await ask(`ids=${id(3)}`), [plain] = await ask(`ids=${id(4)}`);
  assert.deepEqual([named.name, named.starred, plain.name, plain.starred, "markedAt" in plain], ["Price table", false, null, false, false]);
  assert.ok(Date.now() - Date.parse(named.markedAt!) < 60_000);
  const detail = await (await one.GET(new Request("http://x/?turns=1", { headers }), { params: Promise.resolve({ id: id(3) }) })).json() as { session: { markedAt: string } };
  assert.equal(detail.session.markedAt, named.markedAt);
  const before = named.markedAt!;
  await new Promise((r) => setTimeout(r, 5));
  await patch(3, { starred: true });
  assert.ok((await ask(`ids=${id(3)}`))[0].markedAt! > before);
});

test("the title follows the name in Claude Code, piece by piece", async () => {
  process.env.PHD_DB_BACKEND = "memory";
  await resetStores(); resetConfigCache();
  await getStore();
  const deviceId = "laptop-0001", sessionId = id(500), line = (o: object) => JSON.stringify(o) + "\n";
  await registerDevice({ id: deviceId, name: "Laptop" }, localPrincipal());
  let offset = 0;
  const send = async (...lines: object[]) => {
    const chunk = lines.map(line).join(""), r = await applySync({ deviceId, sessionId, offset, chunk }, localPrincipal());
    assert.ok(r.ok);
    offset += Buffer.byteLength(chunk);
    const s = (await getSession(sessionId))!;
    assert.ok(!("titleRank" in s), "bookkeeping, and no part of the session");
    return s.title;
  };
  const says = (content: string) => ({ type: "user", message: { role: "user", content } });
  assert.equal(await send(says("Fix the login")), "Fix the login");
  assert.equal(await send(says("And the footer")), "Fix the login", "the first prompt stays the first");
  assert.equal(await send({ type: "ai-title", aiTitle: "Login repair" }), "Login repair");
  assert.equal(await send({ type: "custom-title", customTitle: "Login page" }), "Login page");
  assert.equal(await send({ type: "ai-title", aiTitle: "Something else" }, says("More")), "Login page", "a later title of Claude does not take the place of the name");
  assert.equal(await send({ type: "custom-title", customTitle: "Login page, done" }), "Login page, done");
});
