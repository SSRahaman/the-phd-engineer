import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  GET /api/claude/sessions/<id>/raw — the copy `phd pull` writes into ~/.claude.

  >>> WHY: it used to read at most 5000 stored pieces (one per Stop hook, so a long-lived session
  passes that), join them into one string and send it: a session past 5000 pieces came back cut
  short with nothing saying so, and a large one was held in memory several times over. Forgetting
  a session had the same cap and left the rest of its bytes in the bucket.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-secdata-raw-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-secdata-raw";
process.env.PHD_AUTH = "required";
delete process.env.PHD_GCS_BUCKET;

const { getDocStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { CLAUDE_SESSIONS, claudeParts } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { registerDevice } = await import("../src/lib/devices");
const { applySync, forgetSession } = await import("../src/lib/claude/sync");
const rawRoute = await import("../src/app/api/claude/sessions/[id]/raw/route");

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

// The proxy signs each request. Syncing 5,003 pieces can outlast a single principal on durable PostgreSQL.
const reader = () => signPrincipal({ kind: "token", userId: "u_reader", name: "read-only", email: null, role: "member", scopes: ["read"], tokenId: "tok_ro", deviceId: null });
const get = (id: string) => rawRoute.GET(new Request(`http://x/api/claude/sessions/${id}/raw`, { headers: { [PRINCIPAL_HEADER]: reader() } }), { params: Promise.resolve({ id }) });
const line = (i: number) => JSON.stringify({ type: i % 2 ? "assistant" : "user", uuid: `u${i}`, timestamp: "2026-12-01T10:00:00Z", message: { role: i % 2 ? "assistant" : "user", content: `step ${i}` } }) + "\n";

const LONG = "44444444-2222-3333-4444-555555555555";
const PIECES = 5_003;
let expected = "";

test("setup: a session synced in more than 5000 pieces (one per Stop hook)", async () => {
  await registerDevice({ id: "dev-long-01", name: "laptop" }, localPrincipal());
  for (let i = 0; i < PIECES; i++) {
    const chunk = line(i);
    const r = await applySync({ deviceId: "dev-long-01", sessionId: LONG, offset: Buffer.byteLength(expected), chunk }, localPrincipal());
    assert.ok(r.ok, JSON.stringify(r));
    expected += chunk;
  }
});

test("the raw copy is every piece, streamed with its exact length", async () => {
  const res = await get(LONG);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-length"), String(Buffer.byteLength(expected)));
  assert.ok(res.body instanceof ReadableStream);
  const text = await res.text();
  assert.equal(text.split("\n").length - 1, PIECES, "no piece past 5000 is dropped");
  assert.equal(text, expected, "byte for byte what the device sent");
});

test("the stream reads one piece at a time, not the whole session up front", async () => {
  const fs = await (globalThis as unknown as { __phdStores: { objects: Promise<{ get: (k: string) => Promise<Buffer | null> }> } }).__phdStores.objects;
  const original = fs.get.bind(fs);
  let reads = 0;
  fs.get = async (k: string) => { reads++; return original(k); };
  try {
    const res = await get(LONG);
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    assert.equal(new TextDecoder().decode(firstChunk.value), line(0));
    assert.ok(reads < 10, `only the first pieces were fetched (${reads})`);
    await reader.cancel();
  } finally {
    fs.get = original;
  }
});

test("a piece that never committed (an upload that died half-way) is not part of the copy", async () => {
  const docs = await getDocStore();
  const end = Buffer.byteLength(expected);
  const key = `claude/sessions/${LONG}/999999.jsonl`;
  await getObjectStore().put(key, line(999_999), "application/x-ndjson");
  await docs.set(claudeParts(LONG), String(end).padStart(15, "0"), { part: 999_999, offset: end, bytes: 10, key, deviceId: "dev-long-01", at: new Date().toISOString() });
  assert.equal(await (await get(LONG)).text(), expected);
});

test("a missing piece breaks the download instead of sending a shorter transcript that looks whole", async () => {
  const MID = "55555555-2222-3333-4444-555555555555";
  let sent = "";
  for (let i = 0; i < 3; i++) {
    const r = await applySync({ deviceId: "dev-long-01", sessionId: MID, offset: Buffer.byteLength(sent), chunk: line(i) }, localPrincipal());
    assert.ok(r.ok);
    sent += line(i);
  }
  await getObjectStore().delete(`claude/sessions/${MID}/000001.jsonl`);
  const res = await get(MID);
  assert.equal(res.status, 200);
  await assert.rejects(res.text(), /missing/);
});

test("forgetting a long session removes every stored piece, not the first 5000", async () => {
  assert.equal((await getObjectStore().list(`claude/sessions/${LONG}/`, 20_000)).length, PIECES + 1);
  assert.equal(await forgetSession(LONG), true);
  assert.equal((await getObjectStore().list(`claude/sessions/${LONG}/`, 20_000)).length, 0, "every piece, the uncommitted one included");
  assert.equal(await (await getDocStore()).get(CLAUDE_SESSIONS, LONG), null);
  assert.equal((await get(LONG)).status, 404);
});
