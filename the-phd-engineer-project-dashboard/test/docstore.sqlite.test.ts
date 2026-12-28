import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SESSIONS, SETTINGS, TTL_COLLECTIONS } from "../src/lib/store/collections";
import type { DocData, DocQuery, DocValue } from "../src/lib/store/docs";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { closeSharedSqlite, openSqlite, sharedSqlite } from "../src/lib/store/sqlite/db";
import { SWEEP_EVERY_MS, SqliteDocStore } from "../src/lib/store/sqlite/docs";
import { SqliteRows } from "../src/lib/store/sqlite/rows";
import { conformance } from "./docstoreConformance";

/*
  The document store on SQLITE — sign-ins, tokens, devices and synced Claude sessions for a
  dashboard that runs on a machine of your own. Runs everywhere; needs no service.

  1. the SAME conformance suite the memory and Firestore adapters pass (docstoreConformance.ts);
  2. the adapter beside the reference adapter for every value type against every operator — the
     place where SQLite's own idea of "equal" and "less than" differs from the contract's;
  3. what only this adapter has: documents that expire, and a file that outlives the process.
*/

conformance({
  name: "sqlite",
  async make() {
    const db = await openSqlite(":memory:");
    return { docs: new SqliteDocStore(() => Promise.resolve(db)), close: async () => db.close() };
  },
});

// ── beside the reference adapter ─────────────────────────────────────────────

const ASTRAL = String.fromCodePoint(0x1f600);
const LAST_BMP = String.fromCodePoint(0xffff);

/* One field, `v`, holding every kind of value a document can hold — and one document without it. */
const MIX: Array<[string, DocData]> = [
  ["d09", { v: "" }], ["d03", { v: false }], ["d17", { v: 2, tag: "t" }], ["d01", { v: null, n: 1 }],
  ["d12", { v: { a: 1 } }], ["d06", { v: 1.5 }], ["d15", { v: "b", tag: "t" }], ["d08", { v: "1" }],
  ["d02", { v: true }], ["d13", { other: "x", tag: "t" }], ["d05", { v: 1 }], ["d11", { v: [1] }],
  ["d04", { v: 0 }], ["d16", { v: "a", tag: "t" }], ["d10", { v: "true" }], ["d07", { v: -2 }],
  ["d14", { v: "[1]" }], ["d18", { v: 2, tag: "u" }], ["d19", { v: ASTRAL }], ["d20", { v: LAST_BMP, tag: "t" }],
  ["d21", { v: null, tag: "t" }], ["d22", { v: "{\"a\":1}" }],
  ["d23", { v: [0] }],   // as text it would sort BEFORE d11's list; lists have no order, so the id decides
];

async function pair() {
  const ref = new MemoryDocStore();
  const db = await openSqlite(":memory:");
  const sql = new SqliteDocStore(() => Promise.resolve(db));
  for (const [id, data] of MIX) { await ref.set("mix", id, data); await sql.set("mix", id, data); }
  await ref.set("other", "x1", { v: 1 }); await sql.set("other", "x1", { v: 1 });
  return { ref, sql, db, close: () => db.close() };
}

test("sqlite docs: every value type against every operator gives the reference adapter's answer", async () => {
  const { ref, sql, db, close } = await pair();
  const values: DocValue[] = [null, true, false, 0, 1, 1.5, 2, -2, 99, "", "1", "a", "b", "true", "[1]", "{\"a\":1}", ASTRAL, LAST_BMP, "zzz"];
  let asked = 0, found = 0;
  try {
    for (const value of values) {
      for (const op of ["==", "<", "<=", ">", ">="] as const) {
        if (value === null && op !== "==") continue;
        for (const extra of [undefined, ["tag", "==", "t"] as [string, "==", DocValue]]) {
          // With a limit too: a statement that read one document too many would cut a different one.
          for (const limit of [undefined, 1, 3]) {
            const q: DocQuery = { where: extra ? [extra, ["v", op, value]] : [["v", op, value]], ...(limit ? { limit } : {}) };
            const want = await ref.query("mix", q);
            const what = `v ${op} ${JSON.stringify(value)}${extra ? " and a tag" : ""}${limit ? ` limit ${limit}` : ""}`;
            assert.deepEqual(await sql.query("mix", q), want, what);
            // The statement ALONE must already be right: the adapter's second pass would hide a loose one.
            assert.deepEqual(SqliteDocStore.sqlOnly(db, "mix", q), want, `the statement alone: ${what}`);
            if (op === "==" && !limit) assert.equal(await sql.count("mix", { ...(extra && { tag: "t" }), v: value }), want.length, `counted: ${what}`);
            asked++; found += want.length;
          }
        }
      }
    }
    assert.ok(asked > 500 && found > 500, `the comparison really asked (${asked}) and really found (${found})`);
    assert.deepEqual((await sql.query("mix", { where: [["v", "==", 1]] })).map((d) => d.id), ["d05"], "the number 1 is not true, and not the text \"1\"");
    assert.deepEqual((await sql.query("mix", { where: [["v", "==", true]] })).map((d) => d.id), ["d02"], "true is not the number 1");
    assert.deepEqual((await sql.query("mix", { where: [["v", "==", null]] })).map((d) => d.id), ["d01", "d21"], "null is an explicit null, never a missing field");
    assert.deepEqual((await sql.query("mix", { where: [["v", "==", "[1]"]] })).map((d) => d.id), ["d14"], "a text is not the list that prints the same");
  } finally { close(); }
});

test("sqlite docs: order, limit and the id cursor cut the same documents as the reference adapter", async () => {
  const { ref, sql, db, close } = await pair();
  const queries: Array<[string, DocQuery | undefined]> = [
    ["no query: by id", undefined],
    ["a limit in id order", { limit: 5 }],
    ["after an id", { afterId: "d05", limit: 4 }],
    ["after an id that is not there", { afterId: "d05x" }],
    ["after nothing", { afterId: "" }],
    ["after the last id", { afterId: "d23" }],
    ["a filter and a cursor", { where: [["tag", "==", "t"]], afterId: "d15" }],
    ["ascending: null, booleans, numbers, text; lists and objects last; missing left out", { orderBy: ["v", "asc"] }],
    ["descending reverses everything, ties included", { orderBy: ["v", "desc"] }],
    ["ascending, the first three", { orderBy: ["v", "asc"], limit: 3 }],
    ["ascending, past the booleans", { orderBy: ["v", "asc"], limit: 7 }],
    ["descending, the first four", { orderBy: ["v", "desc"], limit: 4 }],
    ["a filter, an order and a limit", { where: [["tag", "==", "t"]], orderBy: ["v", "desc"], limit: 3 }],
    ["an inequality with no order runs ascending on its field", { where: [["v", ">=", 0]], limit: 3 }],
    ["an inequality, descending", { where: [["v", "<", "b"]], orderBy: ["v", "desc"] }],
    ["order by a field most documents lack", { orderBy: ["tag", "asc"] }],
    ["order by a field nothing has", { orderBy: ["nothing", "asc"] }],
    ["two numbers that tie break on the id", { where: [["v", "==", 2]], orderBy: ["v", "desc"] }],
  ];
  try {
    for (const [name, q] of queries) {
      const want = await ref.query("mix", q);
      assert.deepEqual(await sql.query("mix", q), want, name);
      assert.deepEqual(SqliteDocStore.sqlOnly(db, "mix", q), want, `the statement alone: ${name}`);
    }
    const asc = (await sql.query("mix", { orderBy: ["v", "asc"] })).map((d) => d.id);
    assert.equal(asc.length, MIX.length - 1, "the one document without the field is left out");
    assert.deepEqual(asc.slice(0, 4), ["d01", "d21", "d03", "d02"], "nulls by id, then false before true");
    assert.deepEqual(asc.slice(-3), ["d11", "d12", "d23"], "lists and objects come last, in id order");
    assert.ok(asc.indexOf("d20") < asc.indexOf("d19"), "text sorts by code point: the last basic-plane character before an emoji");
    assert.deepEqual(await sql.query("other"), [{ id: "x1", v: 1 }], "another collection is another list");
  } finally { close(); }
});

test("sqlite docs: a field name is checked before it is written into a statement", async () => {
  const { sql, db, close } = await pair();
  try {
    for (const field of ["v') OR 1=1 --", "v'", "a b", "", "1v", "v.x", "v\"", "id"]) {
      await assert.rejects(sql.query("mix", { where: [[field, "==", 1]] }), /invalid query field/, field);
      await assert.rejects(sql.query("mix", { orderBy: [field, "asc"] }), /invalid orderBy field/, field);
      await assert.rejects(sql.deleteWhere("mix", { where: [[field, "==", 1]] }), /invalid query field/, field);
    }
    await assert.rejects(sql.query("mix", { where: [["v", "LIKE" as "==", "%"]] }), /invalid query operator/);
    assert.equal(db.get<{ n: number }>("SELECT count(*) AS n FROM docs WHERE coll = 'mix'")?.n, MIX.length, "nothing was deleted");
    assert.deepEqual((await sql.query("mix", { where: [["v", "==", "v') OR 1=1 --"]] })), [], "as a VALUE the same text is just text");
    assert.equal((await sql.query<{ tag: string }>("mix", { where: [["tag", "==", "t"]] })).length, 6);
    await sql.increment("mix", "odd", "v') OR 1=1 --");
    assert.deepEqual(await sql.get("mix", "odd"), { id: "odd", "v') OR 1=1 --": 1 }, "a field that is only stored may be any text");
  } finally { close(); }
});

test("sqlite docs: writes of many are all or nothing; create and increment are atomic", async () => {
  const { ref, sql, close } = await pair();
  try {
    for (const d of [ref, sql]) {
      assert.equal(await d.create("mix", "new1", { n: 1 }), true);
      assert.equal(await d.create("mix", "new1", { n: 2 }), false);
      assert.deepEqual(await d.get("mix", "new1"), { id: "new1", n: 1 }, "the second create wrote nothing");
      assert.deepEqual([await d.increment("count", "c", "n"), await d.increment("count", "c", "n", 5), await d.increment("count", "c", "other", -1)], [1, 6, -1]);
      assert.deepEqual(await d.get("count", "c"), { id: "c", n: 6, other: -1 });
      await d.set("count", "s", { n: "text" });
      assert.equal(await d.increment("count", "s", "n"), 1, "a field that is not a number starts again from 0");
      assert.deepEqual(await d.collections(), ["count", "mix", "other"]);
    }
    await assert.rejects(sql.setMany(SESSIONS, [{ id: "a", data: { v: 1 } }, { id: "b", data: { v: 2, expireAt: "not a date" } }]), /expireAt must be an ISO-8601 timestamp/);
    assert.deepEqual(await sql.query(SESSIONS), [], "the document before the bad one was not kept");
    await assert.rejects(sql.setMany(SESSIONS, [{ id: "a", data: { v: 1 } }, { id: "b/c", data: { v: 2 } }]), /invalid document id/);
    assert.deepEqual(await sql.query(SESSIONS), []);
    await sql.setMany(SESSIONS, [{ id: "a", data: { v: 1 } }, { id: "b", data: { v: 2 } }, { id: "a", data: { v: 3 } }]);
    assert.deepEqual(await sql.query(SESSIONS), [{ id: "a", v: 3 }, { id: "b", v: 2 }]);
    await sql.setMany(SESSIONS, []);
  } finally { close(); }
});

// ── documents that expire ────────────────────────────────────────────────────

const T0 = Date.parse("2026-06-01T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

async function clocked() {
  const db = await openSqlite(":memory:");
  const clock = { now: T0 };
  const docs = new SqliteDocStore(() => Promise.resolve(db), { now: () => clock.now });
  const ids = async (coll: string) => db.all<{ id: string }>("SELECT id FROM docs WHERE coll = ? ORDER BY id", coll).map((r) => r.id);
  return { db, docs, clock, ids, close: () => db.close() };
}

test("sqlite docs: an expired document of an expiring collection is deleted; nothing else is", async () => {
  const { docs, clock, ids, close } = await clocked();
  try {
    assert.ok((TTL_COLLECTIONS as readonly string[]).includes(SESSIONS) && !(TTL_COLLECTIONS as readonly string[]).includes(SETTINGS));
    await docs.set(SESSIONS, "old", { expireAt: iso(T0 + 60_000) });
    await docs.set(SESSIONS, "later", { expireAt: iso(T0 + 3_600_000) });
    await docs.set(SESSIONS, "never", { expireAt: null });
    await docs.set(SESSIONS, "plain", { v: 1 });
    await docs.set(`${SESSIONS}/part`, "old", { expireAt: iso(T0 + 60_000) });
    await docs.set(SETTINGS, "kept", { expireAt: iso(T0 - 86_400_000) });   // not an expiring collection: Firestore has no policy on it either

    clock.now = T0 + 2 * 60_000;                    // past "old", but the sweep ran a moment ago
    await docs.get(SESSIONS, "plain");
    assert.deepEqual(await ids(SESSIONS), ["later", "never", "old", "plain"], "the sweep does not run on every call");

    clock.now = T0 + SWEEP_EVERY_MS;                // the sweep is due
    assert.equal((await docs.get(SESSIONS, "plain"))?.id, "plain");
    assert.deepEqual(await ids(SESSIONS), ["later", "never", "plain"]);
    assert.deepEqual(await ids(`${SESSIONS}/part`), [], "a partition of an expiring collection expires too");
    assert.deepEqual(await ids(SETTINGS), ["kept"]);

    clock.now = T0 + 2 * 3_600_000;
    assert.equal(await docs.sweepExpired(), 1, "asked for directly, it says how many went");
    assert.deepEqual(await ids(SESSIONS), ["never", "plain"]);
    assert.equal(await docs.sweepExpired(), 0);
  } finally { close(); }
});

test("sqlite docs: changing or clearing expireAt changes when the document goes", async () => {
  const { docs, clock, ids, close } = await clocked();
  try {
    await docs.set(SESSIONS, "moved", { expireAt: iso(T0 + 60_000), v: 1 });
    await docs.set(SESSIONS, "cleared", { expireAt: iso(T0 + 60_000) });
    await docs.set(SESSIONS, "replaced", { expireAt: iso(T0 + 60_000) });
    await docs.create(SESSIONS, "created", { expireAt: iso(T0 + 60_000) });
    await docs.set(SESSIONS, "offset", { expireAt: "2026-06-01T05:31:00+05:30" });   // 00:01 UTC, written with an offset
    assert.equal(await docs.patch(SESSIONS, "moved", { expireAt: iso(T0 + 86_400_000) }), true);
    assert.equal(await docs.patch(SESSIONS, "cleared", { expireAt: null }), true);
    await docs.set(SESSIONS, "replaced", { v: 2 });
    await docs.increment(SESSIONS, "moved", "v");
    clock.now = T0 + 3_600_000;
    assert.equal(await docs.sweepExpired(), 2);
    assert.deepEqual(await ids(SESSIONS), ["cleared", "moved", "replaced"], "created and offset went; the three that were changed stayed");
    assert.deepEqual(await docs.get(SESSIONS, "moved"), { id: "moved", expireAt: iso(T0 + 86_400_000), v: 2 }, "the field itself is returned as it was written");
    await assert.rejects(docs.set(SESSIONS, "bad", { expireAt: 12345 }), /expireAt must be an ISO-8601 timestamp string \(or null\)/);
    await assert.rejects(docs.patch(SESSIONS, "moved", { expireAt: "tomorrow" }), /expireAt must be/);
    await assert.rejects(docs.set(SETTINGS, "bad", { expireAt: "tomorrow" }), /expireAt must be/, "a bad value is refused everywhere, as on Firestore");
    assert.equal((await docs.get<{ expireAt: string }>(SESSIONS, "moved"))?.expireAt, iso(T0 + 86_400_000), "a refused patch changed nothing");
  } finally { close(); }
});

// ── one file for everything ──────────────────────────────────────────────────

test("sqlite docs: rows and documents share one file, and both are there after a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phd-sqlite-docs-"));
  const file = path.join(dir, "store.sqlite");
  try {
    const rows = new SqliteRows(() => sharedSqlite(file));
    const docs = new SqliteDocStore(() => sharedSqlite(file));
    await rows.write([{ op: "insert", table: "projects", row: { id: "p1", name: "Kept" } }]);
    await docs.set("users", "u1", { email: null, name: "Owner", roles: ["owner"] });
    await docs.set("claudeTurns/s-1", "t0001", { n: 1 });
    assert.equal(await sharedSqlite(file), await sharedSqlite(file));
    closeSharedSqlite();

    const docs2 = new SqliteDocStore(() => sharedSqlite(file));
    assert.deepEqual(await docs2.get("users", "u1"), { id: "u1", email: null, name: "Owner", roles: ["owner"] });
    assert.deepEqual(await docs2.collections(), ["claudeTurns/s-1", "users"]);
    assert.equal(await new SqliteRows(() => sharedSqlite(file)).count("projects"), 1);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith("store.sqlite")), [], "nothing but the one file and its log");
  } finally { closeSharedSqlite(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sqlite docs: there is no watch — the in-process live feed is the one that is used", () => {
  const docs = new SqliteDocStore(() => openSqlite(":memory:"));
  assert.equal((docs as { watch?: unknown }).watch, undefined);
});
