import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryRows } from "../src/lib/store/memoryRows";
import type { FindOpts, Row, RowDriver, RowWhere } from "../src/lib/store/rows";
import { ROW_INDEXES, assertRowKey, rowForStorage } from "../src/lib/store/sqlShared";
import { PgRows } from "../src/lib/store/postgres/rows";
import { storeSuite } from "./storeSuite";
import { PG_SKIP, PG_URL, freshPg, freshSchema } from "./pgHarness";

/*
  The data store on POSTGRESQL — the option for a dashboard on a machine of your own that wants a
  database server (several processes, another machine, SQL tools).

  Run it:   PHD_TEST_DATABASE_URL=postgresql:///phdtest?host=/path/to/socket npm test
  Without the variable every test here is SKIPPED — `npm test` needs no database server.

  The same three layers of evidence as the SQLite driver (store.sqlite.test.ts):
  1. the SAME scenario suite every row driver passes (storeSuite.ts);
  2. the driver side by side with the reference driver, question by question;
  3. what only a server has: the schema, its number, its migrations, a restart, and the
     characters PostgreSQL cannot store.
*/

if (!PG_URL) {
  test("postgres data store", { skip: PG_SKIP }, () => {});
} else {
  const fresh = async () => {
    const h = await freshPg("rows");
    return { ...h, driver: new PgRows(() => Promise.resolve(h.db)) };
  };

  storeSuite({
    name: "postgres",
    async make() {
      const { driver, close } = await fresh();
      return { driver, close };
    },
  });

  // ── side by side with the reference driver ─────────────────────────────────

  const ASTRAL = String.fromCodePoint(0x1f600);
  const LAST_BMP = String.fromCodePoint(0xffff);

  /* NOT in key order on purpose: rows that tie on the sort column must come back by key, not by arrival. */
  const CARDS: Row[] = [
    { id: "g", column_id: "c3", pos: 1, title: "alpha", tags: ["x", "y"] as unknown as string },
    { id: "i", column_id: "c3", pos: 3, title: "iota", done: false as unknown as number },
    { id: "a", column_id: "c1", pos: 1, title: "alpha", app_ref: null },
    { id: "b", column_id: "c1", pos: 2, title: "Beta" },
    { id: "c", column_id: "c2", pos: "1", title: "gamma", app_ref: "billing" },
    { id: "d", column_id: "c2", pos: 10, title: "delta", app_ref: "stock" },
    { id: "e", column_id: null, pos: null, title: ASTRAL + "z" },
    { id: "f", column_id: "c1", pos: 1.5, title: LAST_BMP + "z", done: true },
    { id: "h", column_id: "c3", pos: -3, title: "", app_ref: "" },
  ];

  async function pair(): Promise<{ ref: RowDriver; sql: PgRows; close(): Promise<void> }> {
    const ref = new MemoryRows();
    const { driver, close } = await fresh();
    await ref.write(CARDS.map((row) => ({ op: "insert" as const, table: "cards", row: rowForStorage(row) })));
    await driver.write(CARDS.map((row) => ({ op: "insert" as const, table: "cards", row })));
    return { ref, sql: driver, close };
  }

  const byId = (rows: Row[]) => [...rows].sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const stored = (rows: Row[]) => rows.map(rowForStorage);

  test("postgres rows: every filter finds exactly what the reference driver finds", async () => {
    const { ref, sql, close } = await pair();
    const questions: Array<[string, RowWhere | undefined]> = [
      ["no filter", undefined],
      ["an empty filter", {}],
      ["one value", { column_id: "c1" }],
      ["two columns", { column_id: "c1", pos: 1 }],
      ["null finds an explicit null and a missing column", { app_ref: null }],
      ["null on the column that is null in one row", { column_id: null }],
      ["an empty string is a value, not 'no value'", { app_ref: "" }],
      ["the number 1", { pos: 1 }],
      ["the text \"1\" is not the number 1", { pos: "1" }],
      ["a fraction", { pos: 1.5 }],
      ["a negative number", { pos: -3 }],
      ["a list", { column_id: ["c1", "c3"] }],
      ["a list of mixed types", { pos: [1, "1"] }],
      ["a list with a null in it", { app_ref: [null, "stock"] as unknown as string[] }],
      ["an empty list finds nothing", { column_id: [] }],
      ["a list nothing is in", { column_id: ["nope"] }],
      ["the key", { id: "c" }],
      ["a list of keys", { id: ["a", "zz", "h"] }],
      ["a list of keys with a null", { id: ["a", null] as unknown as string[] }],
      ["a key asked for as a number", { id: 1 as unknown as string }],
      ["true is not the stored 1", { done: true as unknown as number }],
      ["a list holding true", { done: [true] as unknown as number[] }],
      ["the stored 1 of a flag", { done: 1 }],
      ["undefined finds nothing", { column_id: undefined as unknown as string }],
      ["a column no row has, as null", { never_set: null }],
      ["a column no row has, as a value", { never_set: "x" }],
      ["text that only looks like a list", { tags: "[\"x\",\"y\"]" }],
      ["a quote and a percent sign are just text", { title: "al'ph%a" }],
      ["a text with NUL in it is equal to nothing stored", { title: "al\u0000pha" }],
      ["a lone surrogate is equal to nothing stored", { title: "\ud83d" }],
      ["a list with an unstorable text keeps its other values", { title: ["\u0000", "iota"] }],
      ["a number that is not finite", { pos: Infinity }],
    ];
    try {
      for (const [name, where] of questions) {
        assert.deepEqual(byId(await sql.find("cards", where)), byId(stored(await ref.find("cards", where))), name);
        assert.equal(await sql.count("cards", where), (await ref.find("cards", where)).length, `counted: ${name}`);
      }
      assert.equal((await sql.find("cards", { app_ref: null })).length, 6, "the null question really found rows");
      assert.deepEqual(byId(await sql.find("cards", { app_ref: [null, "stock"] as unknown as string[] })).map((r) => r.id), ["a", "b", "d", "e", "f", "g", "i"]);
      assert.equal((await sql.find("cards", { pos: [1, "1"] })).length, 3, "the mixed list really found rows");
      assert.deepEqual((await sql.find("cards", { title: ["\u0000", "iota"] })).map((r) => r.id), ["i"]);
    } finally { await close(); }
  });

  test("postgres rows: order, limit and omit give the reference driver's rows in the reference driver's order", async () => {
    const { ref, sql, close } = await pair();
    const asks: Array<[string, RowWhere | undefined, FindOpts]> = [
      ["numbers before text, nulls first", undefined, { orderBy: ["pos", "asc"] }],
      ["descending keeps ties in key order", undefined, { orderBy: ["pos", "desc"] }],
      ["text by code point, not by UTF-16 unit or by locale", undefined, { orderBy: ["title", "asc"] }],
      ["text descending", undefined, { orderBy: ["title", "desc"] }],
      ["a column most rows lack", undefined, { orderBy: ["app_ref", "asc"] }],
      ["by key", undefined, { orderBy: ["id", "desc"] }],
      ["the first two", undefined, { orderBy: ["pos", "asc"], limit: 2 }],
      ["a limit of none", undefined, { orderBy: ["pos", "asc"], limit: 0 }],
      ["a negative limit is none", undefined, { orderBy: ["pos", "asc"], limit: -4 }],
      ["a fractional limit rounds down", undefined, { orderBy: ["pos", "asc"], limit: 2.9 }],
      ["a limit past the end", undefined, { orderBy: ["pos", "asc"], limit: 500 }],
      ["no limit at all", undefined, { orderBy: ["pos", "asc"], limit: Infinity }],
      ["filter, then order, then limit", { column_id: ["c1", "c2"] }, { orderBy: ["pos", "desc"], limit: 3 }],
      ["columns left out", { column_id: "c2" }, { orderBy: ["id", "asc"], omit: ["title", "app_ref"] }],
      ["only these columns, though the filter and the order use others", { column_id: "c2" }, { orderBy: ["pos", "asc"], only: ["id", "title"] }],
      ["a true in a list never takes the place of a real match under a limit", { done: [true, 0] as unknown as number[] }, { orderBy: ["id", "asc"], limit: 1 }],
      // The statement must be type-strict by itself: the second pass would drop a wrong row, but only after the limit cut the right one.
      ["the number 1 never takes the place of the text \"1\" under a limit", { pos: "1" }, { orderBy: ["id", "asc"], limit: 1 }],
      ["the text \"1\" never takes the place of the number 1 under a limit", { pos: 1 }, { orderBy: ["id", "desc"], limit: 1 }],
      ["a list: the same, under a limit", { pos: ["1"] }, { orderBy: ["id", "asc"], limit: 1 }],
    ];
    try {
      for (const [name, where, opts] of asks) {
        assert.deepEqual(await sql.find("cards", where, opts), stored(await ref.find("cards", where, opts)), name);
      }
      assert.deepEqual((await sql.find("cards", { pos: 1 }, { orderBy: ["pos", "asc"] })).map((r) => r.id), ["a", "g"], "a tie comes back in key order");
      const titles = (await sql.find("cards", undefined, { orderBy: ["title", "asc"] })).map((r) => r.id);
      assert.ok(titles.indexOf("f") < titles.indexOf("e"), "the last basic-plane character sorts before an emoji");
      assert.ok(titles.indexOf("b") < titles.indexOf("g"), "upper case before lower case (code points), whatever the cluster's locale");
    } finally { await close(); }
  });

  test("postgres rows: more than one list in a filter is refused, as everywhere", async () => {
    const { sql, close } = await pair();
    try {
      await assert.rejects(sql.find("cards", { column_id: ["c1"], pos: [1] }), /at most one list filter/);
    } finally { await close(); }
  });

  test("postgres rows: a batch is all or nothing, and its errors read like the reference driver's", async () => {
    const { ref, sql, close } = await pair();
    try {
      for (const d of [ref, sql]) {
        await assert.rejects(
          d.write([
            { op: "insert", table: "cards", row: { id: "new1", title: "first" } },
            { op: "update", table: "cards", id: "a", patch: { title: "changed" } },
            { op: "insert", table: "cards", row: { id: "b", title: "already there" } },
          ]),
          (e: Error) => e.message === "UNIQUE constraint failed: cards.id",
        );
        assert.equal(await d.get("cards", "new1"), null, "the insert before the failure is gone");
        assert.equal((await d.get("cards", "a"))?.title, "alpha", "the update before the failure is gone");
        await assert.rejects(d.write([{ op: "update", table: "cards", id: "ghost", patch: { title: "x" } }]), (e: Error) => e.message === "update of a missing row: cards/ghost");
        await assert.rejects(d.write([{ op: "insert", table: "cards", row: { title: "no key" } }]), (e: Error) => e.message === "insert into cards without a id");
        await assert.rejects(d.write([{ op: "insert", table: "counters", row: { n: 1 } }]), (e: Error) => e.message === "insert into counters without a name");
        await d.write([{ op: "delete", table: "cards", id: "a" }, { op: "insert", table: "cards", row: { id: "a", title: "again" } }]);
        assert.deepEqual(await d.get("cards", "a"), { id: "a", title: "again" });
        await d.write([{ op: "delete", table: "cards", id: "never-there" }]);
      }
      // A batch that creates a NEW table and then fails takes the table with it, and nothing goes looking for it.
      await assert.rejects(sql.write([
        { op: "insert", table: "brand_new", row: { id: "1" } },
        { op: "insert", table: "cards", row: { id: "b" } },
      ]), /UNIQUE constraint failed/);
      assert.deepEqual(await sql.find("brand_new"), []);
      assert.ok(!(await sql.tables()).includes("brand_new"));
      await sql.write([{ op: "insert", table: "brand_new", row: { id: "1" } }]);
      assert.equal(await sql.count("brand_new"), 1, "the next write creates it for real");
    } finally { await close(); }
  });

  test("postgres rows: an update keeps an explicit null, drops undefined, and turns a flag into 1 or 0", async () => {
    const { ref, sql, close } = await pair();
    try {
      for (const d of [ref, sql]) {
        await d.write([{ op: "update", table: "cards", id: "d", patch: { app_ref: null, title: undefined as unknown as string, done: false as unknown as number, pos: 11 } }]);
        assert.deepEqual(await d.get("cards", "d"), { id: "d", column_id: "c2", pos: 11, title: "delta", app_ref: null, done: 0 });
      }
      assert.deepEqual(await sql.find("cards", { app_ref: null }, { orderBy: ["id", "asc"] }), stored(await ref.find("cards", { app_ref: null }, { orderBy: ["id", "asc"] })));
    } finally { await close(); }
  });

  test("postgres rows: counters, paging and whole-table writes match the reference driver", async () => {
    const { ref, sql, close } = await pair();
    try {
      for (const d of [ref, sql]) {
        assert.equal(await d.counter("card_ref"), null);
        assert.deepEqual([await d.bump("card_ref"), await d.bump("card_ref"), await d.bump("other")], [1, 2, 1]);
        assert.equal(await d.counter("card_ref"), 2);
        assert.deepEqual(await d.find("counters", { name: "card_ref" }), [{ name: "card_ref", n: 2 }]);
        await d.writeAll("cards", [{ id: "a", title: "replaced" }, { id: "", title: "skipped" }, { title: "skipped too" }, { id: "zz", title: "added" }]);
        assert.deepEqual(await d.get("cards", "a"), { id: "a", title: "replaced" }, "writeAll replaces the whole row");
        assert.equal(await d.count("cards"), CARDS.length + 1);
        await d.writeAll("something_new", [{ id: "1", v: 1 }]);
      }
      assert.deepEqual(await sql.tables(), await ref.tables());
      assert.deepEqual(await sql.tables(), ["cards", "counters", "something_new"], "only tables that hold rows are listed");
      for (const [offset, limit] of [[0, 3], [3, 3], [8, 5], [50, 5], [0, 0]]) {
        assert.deepEqual(await sql.readAll("cards", offset, limit), stored(await ref.readAll("cards", offset, limit)), `readAll ${offset}/${limit}`);
      }
      for (const [after, limit] of [[null, 4], ["d", 2], ["zz", 2], ["c", 0], ["", 100]] as Array<[string | null, number]>) {
        assert.deepEqual(await sql.readAfter("cards", after, limit), stored(await ref.readAfter("cards", after, limit)), `readAfter ${after}/${limit}`);
      }
      assert.equal(await sql.count("never_written"), 0);
      assert.deepEqual(await sql.find("never_written"), []);
      assert.equal(await sql.get("never_written", "x"), null);
      assert.ok(!(await sql.tables()).includes("never_written"));
    } finally { await close(); }
  });

  test("postgres rows: fifty bumps at once give fifty different numbers", async () => {
    const { driver, close } = await fresh();
    try {
      const got = await Promise.all(Array.from({ length: 50 }, () => driver.bump("race")));
      assert.deepEqual([...got].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
      assert.equal(await driver.counter("race"), 50);
    } finally { await close(); }
  });

  test("postgres rows: reading a table that was never written creates nothing; the first write creates it", async () => {
    const { db, driver, close } = await fresh();
    const exists = async () => (await db.get<{ t: string | null }>("SELECT to_regclass($1)::text AS t", `${db.s}."r_never_written"`))?.t != null;
    try {
      assert.equal(await driver.count("never_written"), 0);
      assert.deepEqual(await driver.find("never_written", { a: 1 }, { orderBy: ["a", "asc"] }), []);
      assert.equal(await driver.get("never_written", "x"), null);
      assert.deepEqual(await driver.readAll("never_written", 0, 10), []);
      assert.deepEqual(await driver.readAfter("never_written", null, 10), []);
      assert.equal(await exists(), false, "five reads, and still no table");
      await driver.write([{ op: "delete", table: "never_written", id: "x" }]);
      assert.equal(await exists(), true, "a write (even a delete) creates it");
    } finally { await close(); }
  });

  test("postgres rows: a row far larger than a Firestore document is stored whole", async () => {
    const { sql, close } = await pair();
    try {
      const big = "x".repeat(3 * 1024 * 1024);
      await sql.write([{ op: "insert", table: "project_docs", row: { id: "big", project_id: "p1", body: big } }]);
      assert.equal((await sql.get("project_docs", "big"))?.body, big);
      assert.deepEqual(await sql.find("project_docs", { project_id: "p1" }, { omit: ["body"] }), [{ id: "big", project_id: "p1" }]);
    } finally { await close(); }
  });

  // ── the names that are written into a statement ────────────────────────────

  test("postgres rows: a table or column name that is not a plain name never reaches the database", async () => {
    const { sql, close } = await pair();
    const hostile = ["cards; DROP TABLE r_cards", "cards\"", "r_cards--", "", "a b", "x'y", "1abc", "a".repeat(65)];
    try {
      for (const name of hostile) {
        await assert.rejects(sql.find(name), Error, `table ${JSON.stringify(name.slice(0, 20))}`);
        await assert.rejects(sql.write([{ op: "insert", table: name, row: { id: "1" } }]), Error, `write to ${JSON.stringify(name.slice(0, 20))}`);
        await assert.rejects(sql.find("cards", { [name]: "x" }), /column name|table/, `column ${JSON.stringify(name.slice(0, 20))}`);
        await assert.rejects(sql.find("cards", undefined, { orderBy: [name, "asc"] }), /column name/, `order by ${JSON.stringify(name.slice(0, 20))}`);
        await assert.rejects(sql.find("never_written", { [name]: "x" }), /column name|table/, "checked even where the table does not exist");
      }
      assert.equal(await sql.count("cards"), CARDS.length, "the table is still there, with every row");
    } finally { await close(); }
  });

  test("postgres rows: a key Firestore would refuse is refused here too, so a workspace can move between them", async () => {
    const { sql, close } = await pair();
    try {
      for (const key of ["a/b", ".", "..", "__x__", "k".repeat(1501)]) {
        await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: key } }]), /cannot be used as a cards key/, key.slice(0, 10));
        await assert.rejects(sql.writeAll("cards", [{ id: key }]), /cannot be used as a cards key/);
        await assert.rejects(sql.bump(key), /cannot be used as a counters key/);
      }
      assert.equal(assertRowKey("cards", "k".repeat(1500)), "k".repeat(1500));
      await sql.write([{ op: "insert", table: "cards", row: { id: "k".repeat(1500) } }]);
      assert.ok(await sql.get("cards", "k".repeat(1500)), "the longest key Firestore takes is stored");
    } finally { await close(); }
  });

  test("postgres rows: NUL and lone surrogates are refused in a sentence; the six typed characters \\u0000 are just text", async () => {
    const { sql, close } = await pair();
    try {
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: "n1", title: "a\u0000b" } }]), /PostgreSQL cannot store the NUL character \(U\+0000\), and this cards row holds one/);
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: "n2", title: "half \ud83d" } }]), /PostgreSQL cannot store a lone UTF-16 surrogate/);
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: "n3", [`k\u0000`]: 1 } }]), /NUL character/, "a column NAME is checked too");
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: "key\u0000" } }]), /NUL character.*cards key/);
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: "key\udc00" } }]), /lone UTF-16 surrogate.*cards key/, "a key would otherwise be stored as U+FFFD, silently");
      await assert.rejects(sql.write([{ op: "update", table: "cards", id: "a", patch: { title: "\u0000" } }]), /NUL character/);
      await assert.rejects(sql.bump("c\u0000"), /NUL character/);
      assert.equal(await sql.count("cards"), CARDS.length, "nothing was written");
      // As a lookup, the same text is simply not there — what every other backend answers.
      assert.equal(await sql.get("cards", "a\u0000"), null);
      await assert.rejects(sql.write([{ op: "update", table: "cards", id: "a\u0000", patch: { title: "x" } }]), /update of a missing row/);
      await sql.write([{ op: "delete", table: "cards", id: "a\u0000" }]);
      // Text that only LOOKS like an escape, and a whole emoji, are fine.
      const typed = "type \\u0000 or \\ud800 to see it; \\\\u0000 too; " + ASTRAL;
      await sql.write([{ op: "insert", table: "cards", row: { id: "lit", title: typed } }]);
      assert.equal((await sql.get("cards", "lit"))?.title, typed);
      assert.deepEqual((await sql.find("cards", { title: typed })).map((r) => r.id), ["lit"]);
    } finally { await close(); }
  });

  test("postgres rows: every indexed column belongs to a real table, and each index is used by its lookup", async () => {
    const { TABLES } = await import("../src/lib/store/rows");
    const { db, close } = await freshPg("ix");
    try {
      await db.tx(async (q) => {
        await q.run("SET LOCAL enable_seqscan = off");   // a table of no rows would otherwise be scanned, index or not
        for (const [table, columns] of Object.entries(ROW_INDEXES)) {
          assert.ok((TABLES as readonly string[]).includes(table), `${table} is a workspace table`);
          for (const column of columns) {
            const plan = (await q.all<{ "QUERY PLAN": string }>(`EXPLAIN SELECT data FROM ${db.table(table)} WHERE (data->'${column}') = $1::jsonb`, JSON.stringify("x"))).map((r) => r["QUERY PLAN"]).join(" | ");
            assert.match(plan, new RegExp(`ix_${table}_${column}\\b`), `${table}.${column}: ${plan}`);
          }
        }
        const scan = (await q.all<{ "QUERY PLAN": string }>(`EXPLAIN SELECT data FROM ${db.table("cards")} WHERE (data->'title') = $1::jsonb`, JSON.stringify("x"))).map((r) => r["QUERY PLAN"]).join(" | ");
        assert.doesNotMatch(scan, /ix_cards_title/, "a column without an index uses none — the check above can tell the difference");
      });
    } finally { await close(); }
  });

  // ── the schema: its number, its migrations, a restart ──────────────────────

  test("postgres schema: created on first use with its number, kept across a restart, and its keys sort by code point", async () => {
    const { openPg, SCHEMA_VERSION } = await import("../src/lib/store/postgres/pool");
    const schema = freshSchema("restart");
    const db = await openPg(PG_URL, schema);
    try {
      assert.equal((await db.get<{ value: string }>(`SELECT value FROM ${db.meta} WHERE key = 'schema'`))?.value, String(SCHEMA_VERSION));
      const collations = await db.all<{ table_name: string; column_name: string; collation_name: string | null }>(
        "SELECT table_name, column_name, collation_name FROM information_schema.columns WHERE table_schema = $1 AND column_name IN ('id', 'coll', 'key')", schema);
      assert.ok(collations.length > 20 && collations.every((c) => c.collation_name === "C"), "every key column is COLLATE \"C\"");
      const rows = new PgRows(() => Promise.resolve(db));
      await rows.write([{ op: "insert", table: "projects", row: { id: "p1", name: "Kept" } }]);
      assert.equal(await rows.bump("project_ref"), 1);
      await rows.writeAll("something_new", [{ id: "1" }]);
      await db.close();

      const again = await openPg(PG_URL, schema);
      const rows2 = new PgRows(() => Promise.resolve(again), true);
      assert.deepEqual(await rows2.get("projects", "p1"), { id: "p1", name: "Kept" });
      assert.equal(await rows2.bump("project_ref"), 2, "a counter goes on from where it was");
      assert.equal(await rows2.count("something_new"), 1, "a table outside the built-in list is found again after a restart");
      await again.run(`DROP SCHEMA "${schema}" CASCADE`);
      rows2.close();
    } catch (err) { await db.close().catch(() => {}); throw err; }
  });

  test("postgres schema: a schema written by a newer version, or one that holds someone else's tables, is refused and left as it was", async () => {
    const { openPg, SCHEMA_VERSION } = await import("../src/lib/store/postgres/pool");
    const { db, schema, close } = await freshPg("newer");
    try {
      await db.run(`UPDATE ${db.meta} SET value = $1 WHERE key = 'schema'`, String(SCHEMA_VERSION + 1));
      await assert.rejects(openPg(PG_URL, schema), /newer version of the dashboard \(schema 2; this build knows 1\).*left untouched/s);
      assert.equal((await db.get<{ value: string }>(`SELECT value FROM ${db.meta} WHERE key = 'schema'`))?.value, String(SCHEMA_VERSION + 1));
    } finally { await close(); }
    const other = freshSchema("other");
    const { db: admin, close: closeAdmin } = await freshPg("admin");
    try {
      await admin.run(`CREATE SCHEMA "${other}"`);
      await admin.run(`CREATE TABLE "${other}".invoices (id int PRIMARY KEY)`);
      await assert.rejects(openPg(PG_URL, other), /already holds 1 table\(s\) that are not this dashboard's.*PHD_PG_SCHEMA/s);
      const tables = await admin.all<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = $1", other);
      assert.deepEqual(tables.map((t) => t.tablename), ["invoices"], "nothing was added beside it");
    } finally { await admin.run(`DROP SCHEMA IF EXISTS "${other}" CASCADE`); await closeAdmin(); }
  });

  test("postgres schema: migrations run in order inside the schema transaction, and a failing one changes nothing", async () => {
    const { ensureSchema } = await import("../src/lib/store/postgres/pool");
    const { db, close } = await freshPg("migrate");
    const number = async () => (await db.get<{ value: string }>(`SELECT value FROM ${db.meta} WHERE key = 'schema'`))?.value;
    try {
      const ran: number[] = [];
      await ensureSchema(db, {
        version: 3,
        migrations: {
          2: async (q, d) => { ran.push(2); await q.run(`CREATE TABLE ${d.s}.added_by_two (id text PRIMARY KEY)`); },
          3: async (q, d) => { ran.push(3); await q.run(`INSERT INTO ${d.s}.added_by_two VALUES ('from three')`); },
        },
      });
      assert.deepEqual(ran, [2, 3], "each step once, in order");
      assert.equal(await number(), "3");
      await ensureSchema(db, { version: 3, migrations: { 2: async () => { ran.push(99); } } });
      assert.deepEqual(ran, [2, 3], "a schema already at the number runs nothing again");

      await assert.rejects(ensureSchema(db, {
        version: 5,
        migrations: {
          4: async (q, d) => { await q.run(`INSERT INTO ${d.s}.added_by_two VALUES ('from four')`); },
          5: async () => { throw new Error("step five failed"); },
        },
      }), /step five failed/);
      assert.equal(await number(), "3", "the number did not move");
      assert.deepEqual((await db.all<{ id: string }>(`SELECT id FROM ${db.s}.added_by_two ORDER BY id`)).map((r) => r.id), ["from three"], "step four's write was undone with it");
    } finally { await close(); }
  });

  test("postgres schema: a database that is not UTF-8 is refused before anything is written", async (t) => {
    const { openPg } = await import("../src/lib/store/postgres/pool");
    const { db: admin, close } = await freshPg("enc");
    const name = `phdt_ascii_${Date.now().toString(36)}`;
    try {
      try { await admin.run(`CREATE DATABASE ${name} ENCODING 'SQL_ASCII' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'`); }
      catch { t.skip("this role may not create a database"); return; }
      const url = new URL(PG_URL);
      url.pathname = `/${name}`;
      await assert.rejects(openPg(url.toString(), "phd"), /uses the SQL_ASCII encoding.*createdb -E UTF8/s);
    } finally {
      await admin.run(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
      await close();
    }
  });

  test("postgres pool: of two transactions that wait for each other, the one PostgreSQL ends runs again (#card1581)", async () => {
    // A file is replaced while its folder is deleted: the one writes the folder first, the other the file.
    const { driver, db, close } = await fresh();
    try {
      await driver.write(["folder", "file"].map((id) => ({ op: "insert" as const, table: "drive_nodes", row: { id, size: 0 } })));
      let runs = 0, holding = 0, meet!: () => void;
      const both = new Promise<void>((go) => { meet = go; });
      const add = (q: { run(sql: string, id: string): Promise<number> }, id: string) => q.run(`UPDATE ${db.table("drive_nodes")} SET data = jsonb_set(data, '{size}', to_jsonb((data->>'size')::int + 1)) WHERE id = $1`, id);
      const change = (first: string, second: string) => db.tx(async (q) => {
        runs++;
        await add(q, first);
        if (++holding === 2) meet();
        await both;
        await add(q, second);
      });
      await Promise.all([change("folder", "file"), change("file", "folder")]);
      assert.deepEqual([runs, (await driver.find("drive_nodes")).map((r) => r.size)], [3, [2, 2]], "both are stored, and nothing twice");
    } finally { await close(); }
  });

  test("postgres pool: one pool per database and schema per process; closing lets the next caller open again", async () => {
    const { sharedPg, closeSharedPg } = await import("../src/lib/store/postgres/pool");
    const schema = freshSchema("shared");
    const [a, b] = await Promise.all([sharedPg({ url: PG_URL, schema }), sharedPg({ url: PG_URL, schema })]);
    assert.equal(a, b, "two callers share one pool");
    const other = await sharedPg({ url: PG_URL, schema: `${schema}_2` });
    assert.notEqual(other, a, "another schema is another handle");
    await a.run(`DROP SCHEMA "${schema}_2" CASCADE`);
    closeSharedPg();
    const c = await sharedPg({ url: PG_URL, schema });
    assert.notEqual(c, a);
    assert.equal(await new PgRows(() => Promise.resolve(c)).count("projects"), 0);
    await c.run(`DROP SCHEMA "${schema}" CASCADE`);
    closeSharedPg();
    await assert.rejects(sharedPg({ url: PG_URL, schema: "Bad-Name" }), /is not a schema name/);
    await assert.rejects(sharedPg({ url: "", schema }), /PHD_DATABASE_URL is not set/);
    closeSharedPg();
  });
}
