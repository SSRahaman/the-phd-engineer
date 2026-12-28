import { test } from "node:test";
import assert from "node:assert/strict";
import { SESSIONS, SETTINGS, TTL_COLLECTIONS } from "../src/lib/store/collections";
import type { DocData, DocQuery, DocValue } from "../src/lib/store/docs";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { PgDocStore, SWEEP_EVERY_MS } from "../src/lib/store/postgres/docs";
import { PgRows } from "../src/lib/store/postgres/rows";
import { conformance } from "./docstoreConformance";
import { PG_SKIP, PG_URL, freshPg, freshSchema } from "./pgHarness";

/*
  The document store on POSTGRESQL — sign-ins, tokens, devices and synced Claude sessions for a
  dashboard on a machine of your own that runs a database server.

  Run it:   PHD_TEST_DATABASE_URL=postgresql:///phdtest?host=/path/to/socket npm test
  Without the variable every test here is SKIPPED.

  1. the SAME conformance suite every adapter passes (docstoreConformance.ts);
  2. the adapter beside the reference adapter for every value type against every operator — the
     place where PostgreSQL's own idea of "equal" and "less than" differs from the contract's;
  3. what only this adapter has: documents that expire, one schema shared with the rows, and the
     characters PostgreSQL cannot store.
*/

if (!PG_URL) {
  test("postgres document store", { skip: PG_SKIP }, () => {});
} else {
  conformance({
    name: "postgres",
    async make() {
      const { db, close } = await freshPg("docs");
      return { docs: new PgDocStore(() => Promise.resolve(db)), close };
    },
  });

  // ── beside the reference adapter ───────────────────────────────────────────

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
    ["d23", { v: [0] }],
    ["d24", { v: "B" }], ["d25", { v: 1e21 }], ["d26", { v: -0.5 }],   // upper case before lower; a number JSON writes with an exponent
  ];

  async function pair() {
    const ref = new MemoryDocStore();
    const h = await freshPg("mix");
    const sql = new PgDocStore(() => Promise.resolve(h.db));
    for (const [id, data] of MIX) { await ref.set("mix", id, data); await sql.set("mix", id, data); }
    await ref.set("other", "x1", { v: 1 }); await sql.set("other", "x1", { v: 1 });
    return { ref, sql, db: h.db, close: h.close };
  }

  test("postgres docs: every value type against every operator gives the reference adapter's answer", async () => {
    const { ref, sql, db, close } = await pair();
    const values: DocValue[] = [null, true, false, 0, 1, 1.5, 2, -2, 99, -0.5, 1e21, "", "1", "a", "b", "B", "true", "[1]", "{\"a\":1}", ASTRAL, LAST_BMP, "zzz", Infinity, -Infinity, NaN];
    let asked = 0, found = 0;
    try {
      for (const value of values) {
        for (const op of ["==", "<", "<=", ">", ">="] as const) {
          if (value === null && op !== "==") continue;
          for (const extra of [undefined, ["tag", "==", "t"] as [string, "==", DocValue]]) {
            for (const limit of [undefined, 1, 3]) {
              const q: DocQuery = { where: extra ? [extra, ["v", op, value]] : [["v", op, value]], ...(limit ? { limit } : {}) };
              const want = await ref.query("mix", q);
              const what = `v ${op} ${JSON.stringify(value)}${extra ? " and a tag" : ""}${limit ? ` limit ${limit}` : ""}`;
              assert.deepEqual(await sql.query("mix", q), want, what);
              // The statement ALONE must already be right: the adapter's second pass would hide a loose one.
              assert.deepEqual(await PgDocStore.sqlOnly(db, db, "mix", q), want, `the statement alone: ${what}`);
              if (op === "==" && !limit) assert.equal(await sql.count("mix", { ...(extra && { tag: "t" }), v: value }), want.length, `counted: ${what}`);
              asked++; found += want.length;
            }
          }
        }
      }
      assert.ok(asked > 700 && found > 500, `the comparison really asked (${asked}) and really found (${found})`);
      assert.deepEqual((await sql.query("mix", { where: [["v", "==", 1]] })).map((d) => d.id), ["d05"], "the number 1 is not true, and not the text \"1\"");
      assert.deepEqual((await sql.query("mix", { where: [["v", "==", true]] })).map((d) => d.id), ["d02"], "true is not the number 1");
      assert.deepEqual((await sql.query("mix", { where: [["v", "==", null]] })).map((d) => d.id), ["d01", "d21"], "null is an explicit null, never a missing field");
      assert.deepEqual((await sql.query("mix", { where: [["v", "==", "[1]"]] })).map((d) => d.id), ["d14"], "a text is not the list that prints the same");
      assert.deepEqual(await sql.query("mix", { where: [["v", "==", Infinity]] }), [], "Infinity is not the null JSON would write for it");
    } finally { await close(); }
  });

  test("postgres docs: order, limit and the id cursor cut the same documents as the reference adapter", async () => {
    const { ref, sql, db, close } = await pair();
    const queries: Array<[string, DocQuery | undefined]> = [
      ["no query: by id", undefined],
      ["a limit in id order", { limit: 5 }],
      ["after an id", { afterId: "d05", limit: 4 }],
      ["after an id that is not there", { afterId: "d05x" }],
      ["after nothing", { afterId: "" }],
      ["after the last id", { afterId: "d26" }],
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
        assert.deepEqual(await PgDocStore.sqlOnly(db, db, "mix", q), want, `the statement alone: ${name}`);
      }
      const asc = (await sql.query("mix", { orderBy: ["v", "asc"] })).map((d) => d.id);
      assert.equal(asc.length, MIX.length - 1, "the one document without the field is left out");
      assert.deepEqual(asc.slice(0, 4), ["d01", "d21", "d03", "d02"], "nulls by id, then false before true");
      assert.deepEqual(asc.slice(-3), ["d11", "d12", "d23"], "lists and objects come last, in id order");
      assert.ok(asc.indexOf("d20") < asc.indexOf("d19"), "text sorts by code point: the last basic-plane character before an emoji");
      assert.ok(asc.indexOf("d24") < asc.indexOf("d16"), "\"B\" before \"a\", whatever the cluster's locale");
      assert.deepEqual(await sql.query("other"), [{ id: "x1", v: 1 }], "another collection is another list");
    } finally { await close(); }
  });

  test("postgres docs: a field name is checked before it is written into a statement", async () => {
    const { sql, db, close } = await pair();
    try {
      for (const field of ["v') OR 1=1 --", "v'", "a b", "", "1v", "v.x", "v\"", "id"]) {
        await assert.rejects(sql.query("mix", { where: [[field, "==", 1]] }), /invalid query field/, field);
        await assert.rejects(sql.query("mix", { orderBy: [field, "asc"] }), /invalid orderBy field/, field);
        await assert.rejects(sql.deleteWhere("mix", { where: [[field, "==", 1]] }), /invalid query field/, field);
      }
      await assert.rejects(sql.query("mix", { where: [["v", "LIKE" as "==", "%"]] }), /invalid query operator/);
      assert.equal((await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM ${db.docs} WHERE coll = 'mix'`))?.n, MIX.length, "nothing was deleted");
      assert.deepEqual(await sql.query("mix", { where: [["v", "==", "v') OR 1=1 --"]] }), [], "as a VALUE the same text is just text");
      assert.equal((await sql.query<{ tag: string }>("mix", { where: [["tag", "==", "t"]] })).length, 6);
      await sql.increment("mix", "odd", "v') OR 1=1 --");
      assert.deepEqual(await sql.get("mix", "odd"), { id: "odd", "v') OR 1=1 --": 1 }, "a field that is only stored may be any text");
    } finally { await close(); }
  });

  test("postgres docs: writes of many are all or nothing; create and increment are atomic", async () => {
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
      await assert.rejects(sql.setMany(SESSIONS, [{ id: "a", data: { v: 1 } }, { id: "b", data: { v: "\u0000" } }]), /NUL character/);
      assert.deepEqual(await sql.query(SESSIONS), []);
      await sql.setMany(SESSIONS, [{ id: "a", data: { v: 1 } }, { id: "b", data: { v: 2 } }, { id: "a", data: { v: 3 } }]);
      assert.deepEqual(await sql.query(SESSIONS), [{ id: "a", v: 3 }, { id: "b", v: 2 }]);
      await sql.setMany(SESSIONS, []);
      const wins = await Promise.all(Array.from({ length: 40 }, () => sql.increment("count", "race", "n")));
      assert.deepEqual([...wins].sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i + 1), "forty increments at once, forty different numbers");
    } finally { await close(); }
  });

  test("postgres docs: NUL and lone surrogates are refused in a sentence; as a lookup they are simply not there", async () => {
    const { sql, close } = await pair();
    try {
      await assert.rejects(sql.set("mix", "nul", { text: "a\u0000b" }), /PostgreSQL cannot store the NUL character \(U\+0000\), and this document holds one/);
      await assert.rejects(sql.set("mix", "half", { text: `x\ud83d` }), /PostgreSQL cannot store a lone UTF-16 surrogate/);
      await assert.rejects(sql.create("mix", "half", { deep: { list: ["\udc00"] } }), /lone UTF-16 surrogate/, "anywhere in the document");
      await assert.rejects(sql.patch("mix", "d01", { ["k\u0000"]: 1 }), /NUL character/, "a field NAME is checked too");
      await assert.rejects(sql.increment("mix", "d01", "n\u0000"), /NUL character.*field name/);
      assert.equal(await sql.get("mix", "nul"), null);
      assert.deepEqual(await sql.get("mix", "d01"), { id: "d01", v: null, n: 1 }, "the refused patch changed nothing");
      // Typed text that only LOOKS like an escape, and a whole emoji, store and match.
      const typed = "type \\u0000 or \\ud800 to see it; \\\\u0000 too; " + ASTRAL;
      await sql.set("mix", "lit", { text: typed });
      assert.equal((await sql.get<{ text: string }>("mix", "lit"))?.text, typed);
      assert.deepEqual((await sql.query("mix", { where: [["text", "==", typed]] })).map((d) => d.id), ["lit"]);
      // An email someone typed with a NUL in it is "no such user", as on every other backend.
      assert.deepEqual(await sql.query("mix", { where: [["text", "==", "a\u0000b"]] }), []);
      assert.deepEqual(await sql.query("mix", { where: [["text", "==", "\ud800"]] }), []);
      await assert.rejects(sql.query("mix", { where: [["text", ">", "a\u0000"]] }), /cannot compare with a text that holds the NUL character or a lone surrogate/);
    } finally { await close(); }
  });

  // ── documents that expire ──────────────────────────────────────────────────

  const T0 = Date.parse("2026-06-01T00:00:00.000Z");
  const iso = (ms: number) => new Date(ms).toISOString();

  async function clocked() {
    const h = await freshPg("ttl");
    const clock = { now: T0 };
    const docs = new PgDocStore(() => Promise.resolve(h.db), { now: () => clock.now });
    const ids = async (coll: string) => (await h.db.all<{ id: string }>(`SELECT id FROM ${h.db.docs} WHERE coll = $1 ORDER BY id`, coll)).map((r) => r.id);
    return { db: h.db, docs, clock, ids, close: h.close };
  }

  test("postgres docs: an expired document of an expiring collection is deleted; nothing else is", async () => {
    const { docs, clock, ids, close } = await clocked();
    try {
      assert.ok((TTL_COLLECTIONS as readonly string[]).includes(SESSIONS) && !(TTL_COLLECTIONS as readonly string[]).includes(SETTINGS));
      await docs.set(SESSIONS, "old", { expireAt: iso(T0 + 60_000) });
      await docs.set(SESSIONS, "later", { expireAt: iso(T0 + 3_600_000) });
      await docs.set(SESSIONS, "never", { expireAt: null });
      await docs.set(SESSIONS, "plain", { v: 1 });
      await docs.set(`${SESSIONS}/part`, "old", { expireAt: iso(T0 + 60_000) });
      await docs.set(SETTINGS, "kept", { expireAt: iso(T0 - 86_400_000) });

      clock.now = T0 + 2 * 60_000;
      await docs.get(SESSIONS, "plain");
      assert.deepEqual(await ids(SESSIONS), ["later", "never", "old", "plain"], "the sweep does not run on every call");

      clock.now = T0 + SWEEP_EVERY_MS;
      assert.equal((await docs.get(SESSIONS, "plain"))?.id, "plain");
      assert.deepEqual(await ids(SESSIONS), ["later", "never", "plain"]);
      assert.deepEqual(await ids(`${SESSIONS}/part`), [], "a partition of an expiring collection expires too");
      assert.deepEqual(await ids(SETTINGS), ["kept"]);

      clock.now = T0 + 2 * 3_600_000;
      assert.equal(await docs.sweepExpired(), 1, "asked for directly, it says how many went");
      assert.deepEqual(await ids(SESSIONS), ["never", "plain"]);
      assert.equal(await docs.sweepExpired(), 0);
    } finally { await close(); }
  });

  test("postgres docs: changing or clearing expireAt changes when the document goes", async () => {
    const { docs, clock, ids, close } = await clocked();
    try {
      await docs.set(SESSIONS, "moved", { expireAt: iso(T0 + 60_000), v: 1 });
      await docs.set(SESSIONS, "cleared", { expireAt: iso(T0 + 60_000) });
      await docs.set(SESSIONS, "replaced", { expireAt: iso(T0 + 60_000) });
      await docs.set(SESSIONS, "untouched", { expireAt: iso(T0 + 60_000), v: 1 });
      await docs.create(SESSIONS, "created", { expireAt: iso(T0 + 60_000) });
      await docs.set(SESSIONS, "offset", { expireAt: "2026-06-01T05:31:00+05:30" });
      assert.equal(await docs.patch(SESSIONS, "moved", { expireAt: iso(T0 + 86_400_000) }), true);
      assert.equal(await docs.patch(SESSIONS, "cleared", { expireAt: null }), true);
      assert.equal(await docs.patch(SESSIONS, "untouched", { v: 2 }), true, "a patch that does not name expireAt keeps the expiry");
      await docs.set(SESSIONS, "replaced", { v: 2 });
      await docs.increment(SESSIONS, "moved", "v");
      clock.now = T0 + 3_600_000;
      assert.equal(await docs.sweepExpired(), 3);
      assert.deepEqual(await ids(SESSIONS), ["cleared", "moved", "replaced"], "created, offset and untouched went; the three that were changed stayed");
      assert.deepEqual(await docs.get(SESSIONS, "moved"), { id: "moved", expireAt: iso(T0 + 86_400_000), v: 2 }, "the field itself is returned as it was written");
      await assert.rejects(docs.set(SESSIONS, "bad", { expireAt: 12345 }), /expireAt must be an ISO-8601 timestamp string \(or null\)/);
      await assert.rejects(docs.patch(SESSIONS, "moved", { expireAt: "tomorrow" }), /expireAt must be/);
      await assert.rejects(docs.set(SETTINGS, "bad", { expireAt: "tomorrow" }), /expireAt must be/, "a bad value is refused everywhere, as on Firestore");
      assert.equal((await docs.get<{ expireAt: string }>(SESSIONS, "moved"))?.expireAt, iso(T0 + 86_400_000), "a refused patch changed nothing");
    } finally { await close(); }
  });

  // ── one schema for everything ──────────────────────────────────────────────

  test("postgres docs: rows and documents share one schema and one pool, and both are there after a restart", async () => {
    const { sharedPg, closeSharedPg } = await import("../src/lib/store/postgres/pool");
    const target = { url: PG_URL, schema: freshSchema("both") };
    try {
      const rows = new PgRows(() => sharedPg(target));
      const docs = new PgDocStore(() => sharedPg(target));
      await rows.write([{ op: "insert", table: "projects", row: { id: "p1", name: "Kept" } }]);
      await docs.set("users", "u1", { email: null, name: "Owner", roles: ["owner"] });
      await docs.set("claudeTurns/s-1", "t0001", { n: 1 });
      assert.equal(await sharedPg(target), await sharedPg(target));
      closeSharedPg();

      const docs2 = new PgDocStore(() => sharedPg(target));
      assert.deepEqual(await docs2.get("users", "u1"), { id: "u1", email: null, name: "Owner", roles: ["owner"] });
      assert.deepEqual(await docs2.collections(), ["claudeTurns/s-1", "users"]);
      assert.equal(await new PgRows(() => sharedPg(target)).count("projects"), 1);
    } finally {
      await (await sharedPg(target)).run(`DROP SCHEMA "${target.schema}" CASCADE`);
      closeSharedPg();
    }
  });

  test("postgres docs: there is no watch — the in-process live feed is the one that is used", () => {
    const docs = new PgDocStore(() => Promise.reject(new Error("not opened")));
    assert.equal((docs as { watch?: unknown }).watch, undefined);
  });
}
