import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryRows } from "../src/lib/store/memoryRows";
import type { FindOpts, Row, RowDriver, RowWhere } from "../src/lib/store/rows";
import { ROW_INDEXES, assertRowKey, colExpr, jsonName, rowForStorage } from "../src/lib/store/sqlShared";
import { SCHEMA_VERSION, closeSharedSqlite, openSqlite, sharedSqlite } from "../src/lib/store/sqlite/db";
import { SqliteRows } from "../src/lib/store/sqlite/rows";
import { storeSuite } from "./storeSuite";

/*
  The data store on SQLITE — the database of a dashboard that runs on a machine of your own.
  Runs everywhere: SQLite is part of Node, so there is no service to start and nothing to skip.

  Three layers of evidence:
  1. the SAME scenario suite the memory and Firestore drivers pass (storeSuite.ts);
  2. the driver side by side with the reference driver, question by question — a null filter, a
     text "1" against a number 1, a list, an order with characters outside the basic plane;
  3. the things only a FILE has: who may read it, whether it survives a restart, and the two kinds
     of file this build must refuse to write to.
*/

const memoryDriver = async () => {
  const db = await openSqlite(":memory:");
  return { db, driver: new SqliteRows(() => Promise.resolve(db), true) };
};

storeSuite({
  name: "sqlite",
  async make() {
    const { db, driver } = await memoryDriver();
    return { driver, close: async () => db.close() };
  },
});

// ── side by side with the reference driver ───────────────────────────────────

const ASTRAL = String.fromCodePoint(0x1f600);   // outside the basic plane: UTF-16 order and code-point order disagree
const LAST_BMP = String.fromCodePoint(0xffff);  // the last basic-plane character: sorts BEFORE the one above by code point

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

async function pair(): Promise<{ ref: RowDriver; sql: RowDriver; close(): void }> {
  const ref = new MemoryRows();
  const { db, driver } = await memoryDriver();
  // The reference keeps a list as a list; every real database keeps its JSON text. Give the reference the stored form.
  await ref.write(CARDS.map((row) => ({ op: "insert" as const, table: "cards", row: rowForStorage(row) })));
  await driver.write(CARDS.map((row) => ({ op: "insert" as const, table: "cards", row })));
  return { ref, sql: driver, close: () => db.close() };
}

const byId = (rows: Row[]) => [...rows].sort((x, y) => String(x.id).localeCompare(String(y.id)));
/** The reference keeps an object as an object; the stored form is its JSON text. Compare the stored form. */
const stored = (rows: Row[]) => rows.map(rowForStorage);

test("sqlite rows: every filter finds exactly what the reference driver finds", async () => {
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
    ["a key asked for as a number", { id: 1 as unknown as string }],
    ["true is not the stored 1", { done: true as unknown as number }],
    ["a list holding true", { done: [true] as unknown as number[] }],
    ["the stored 1 of a flag", { done: 1 }],
    ["undefined finds nothing", { column_id: undefined as unknown as string }],
    ["a column no row has, as null", { never_set: null }],
    ["a column no row has, as a value", { never_set: "x" }],
    ["text that only looks like a list", { tags: "[\"x\",\"y\"]" }],
    ["a quote and a percent sign are just text", { title: "al'ph%a" }],
  ];
  try {
    for (const [name, where] of questions) {
      assert.deepEqual(byId(await sql.find("cards", where)), byId(stored(await ref.find("cards", where))), name);
      assert.equal(await sql.count("cards", where), (await ref.find("cards", where)).length, `counted: ${name}`);
    }
    assert.equal((await sql.find("cards", { app_ref: null })).length, 6, "the null question really found rows");
    assert.deepEqual(byId(await sql.find("cards", { app_ref: [null, "stock"] as unknown as string[] })).map((r) => r.id), ["a", "b", "d", "e", "f", "g", "i"], "the list with a null found the rows without a value too");
    assert.equal((await sql.find("cards", { pos: [1, "1"] })).length, 3, "the mixed list really found rows");
  } finally { close(); }
});

test("sqlite rows: order, limit and omit give the reference driver's rows in the reference driver's order", async () => {
  const { ref, sql, close } = await pair();
  const asks: Array<[string, RowWhere | undefined, FindOpts]> = [
    ["numbers before text, nulls first", undefined, { orderBy: ["pos", "asc"] }],
    ["descending keeps ties in key order", undefined, { orderBy: ["pos", "desc"] }],
    ["text by code point, not by UTF-16 unit", undefined, { orderBy: ["title", "asc"] }],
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
  ];
  try {
    for (const [name, where, opts] of asks) {
      assert.deepEqual(await sql.find("cards", where, opts), stored(await ref.find("cards", where, opts)), name);
    }
    assert.deepEqual(await sql.find("cards", { done: [true, 0] as unknown as number[] }, { orderBy: ["id", "asc"], limit: 1, omit: ["column_id", "pos", "title"] }), [{ id: "i", done: 0 }]);
    assert.deepEqual((await sql.find("cards", { pos: 1 }, { orderBy: ["pos", "asc"] })).map((r) => r.id), ["a", "g"], "a tie comes back in key order");
    const titles = (await sql.find("cards", undefined, { orderBy: ["title", "asc"] })).map((r) => r.id);
    assert.ok(titles.indexOf("f") < titles.indexOf("e"), "the last basic-plane character sorts before an emoji");
  } finally { close(); }
});

test("sqlite rows: more than one list in a filter is refused, as everywhere", async () => {
  const { sql, close } = await pair();
  try {
    await assert.rejects(sql.find("cards", { column_id: ["c1"], pos: [1] }), /at most one list filter/);
  } finally { close(); }
});

test("sqlite rows: a batch is all or nothing, and its errors read like the reference driver's", async () => {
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
      // delete, then insert the same key again, in one batch
      await d.write([{ op: "delete", table: "cards", id: "a" }, { op: "insert", table: "cards", row: { id: "a", title: "again" } }]);
      assert.deepEqual(await d.get("cards", "a"), { id: "a", title: "again" });
      await d.write([{ op: "delete", table: "cards", id: "never-there" }]);
    }
  } finally { close(); }
});

test("sqlite rows: an update keeps an explicit null, drops undefined, and turns a flag into 1 or 0", async () => {
  const { ref, sql, close } = await pair();
  try {
    for (const d of [ref, sql]) {
      await d.write([{ op: "update", table: "cards", id: "d", patch: { app_ref: null, title: undefined as unknown as string, done: false as unknown as number, pos: 11 } }]);
      assert.deepEqual(await d.get("cards", "d"), { id: "d", column_id: "c2", pos: 11, title: "delta", app_ref: null, done: 0 });
    }
    assert.deepEqual(await sql.find("cards", { app_ref: null }, { orderBy: ["id", "asc"] }), stored(await ref.find("cards", { app_ref: null }, { orderBy: ["id", "asc"] })));
  } finally { close(); }
});

test("sqlite rows: counters, paging and whole-table writes match the reference driver", async () => {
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
  } finally { close(); }
});

test("sqlite rows: reading a table that was never written creates nothing; the first write creates it", async () => {
  const { db, driver } = await memoryDriver();
  try {
    assert.equal(await driver.count("never_written"), 0);
    assert.deepEqual(await driver.find("never_written", { a: 1 }, { orderBy: ["a", "asc"] }), []);
    assert.equal(await driver.get("never_written", "x"), null);
    assert.deepEqual(await driver.readAll("never_written", 0, 10), []);
    assert.deepEqual(await driver.readAfter("never_written", null, 10), []);
    assert.equal(db.hasTable("r_never_written"), false, "five reads, and still no table");
    await driver.write([{ op: "delete", table: "never_written", id: "x" }]);
    assert.equal(db.hasTable("r_never_written"), true, "a write (even a delete) creates it");
  } finally { db.close(); }
});

test("sqlite rows: a row far larger than a Firestore document is stored whole", async () => {
  const { sql, close } = await pair();
  try {
    const big = "x".repeat(3 * 1024 * 1024);
    await sql.write([{ op: "insert", table: "project_docs", row: { id: "big", project_id: "p1", body: big } }]);
    assert.equal((await sql.get("project_docs", "big"))?.body, big);
    assert.deepEqual(await sql.find("project_docs", { project_id: "p1" }, { omit: ["body"] }), [{ id: "big", project_id: "p1" }]);
  } finally { close(); }
});

// ── the names that are written into a statement ──────────────────────────────

test("sqlite rows: a table or column name that is not a plain name never reaches the database", async () => {
  const { sql, close } = await pair();
  const hostile = ["cards; DROP TABLE r_cards", "cards\"", "r_cards--", "", "a b", "x'y", "1abc", "a".repeat(65)];
  try {
    for (const name of hostile) {
      await assert.rejects(sql.find(name), Error, `table ${JSON.stringify(name.slice(0, 20))}`);
      await assert.rejects(sql.write([{ op: "insert", table: name, row: { id: "1" } }]), Error, `write to ${JSON.stringify(name.slice(0, 20))}`);
      await assert.rejects(sql.find("cards", { [name]: "x" }), /column name|table/, `column ${JSON.stringify(name.slice(0, 20))}`);
      await assert.rejects(sql.find("cards", undefined, { orderBy: [name, "asc"] }), /column name/, `order by ${JSON.stringify(name.slice(0, 20))}`);
      assert.throws(() => jsonName(name));
    }
    assert.equal(await sql.count("cards"), CARDS.length, "the table is still there, with every row");
    assert.equal(colExpr("project_id"), "json_extract(data,'$.project_id')");
  } finally { close(); }
});

test("sqlite rows: a key Firestore would refuse is refused here too, so a workspace can move between them", async () => {
  const { sql, close } = await pair();
  try {
    for (const key of ["a/b", ".", "..", "__x__", "k".repeat(1501)]) {
      await assert.rejects(sql.write([{ op: "insert", table: "cards", row: { id: key } }]), /cannot be used as a cards key/, key.slice(0, 10));
      await assert.rejects(sql.writeAll("cards", [{ id: key }]), /cannot be used as a cards key/);
      await assert.rejects(sql.bump(key), /cannot be used as a counters key/);
    }
    assert.equal(assertRowKey("cards", "k".repeat(1500)), "k".repeat(1500));
    assert.equal(assertRowKey("cards", 42), "42");
    assert.throws(() => assertRowKey("cards", ASTRAL.repeat(376)), /cannot be used/, "the limit is in bytes, not characters");
  } finally { close(); }
});

test("sqlite rows: every indexed column belongs to a real table, and each index is used by its lookup", async () => {
  const { TABLES } = await import("../src/lib/store/rows");
  const db = await openSqlite(":memory:");
  try {
    for (const [table, columns] of Object.entries(ROW_INDEXES)) {
      assert.ok((TABLES as readonly string[]).includes(table), `${table} is a workspace table`);
      for (const column of columns) {
        const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT data FROM "r_${table}" WHERE ${colExpr(column)} = ?`, "x").map((r) => r.detail).join(" | ");
        assert.match(plan, new RegExp(`USING INDEX ix_${table}_${column}\\b`), `${table}.${column}: ${plan}`);
      }
    }
    const scan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT data FROM "r_cards" WHERE ${colExpr("title")} = ?`, "x").map((r) => r.detail).join(" | ");
    assert.match(scan, /SCAN/, "a column without an index is a scan — the check above can tell the difference");
  } finally { db.close(); }
});

// ── the things only a file has ───────────────────────────────────────────────

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "phd-sqlite-"));
/* node:sqlite is newer than this project's Node typings; the calls the fixtures need are typed here. */
interface RawDb { exec(sql: string): void; close(): void }
const rawDb = async (file: string): Promise<RawDb> => new ((await import("node:sqlite" as string)) as { DatabaseSync: new (file: string) => RawDb }).DatabaseSync(file);

test("sqlite file: private to its owner, write-ahead logged, and still there after a restart", async () => {
  const dir = tmp();
  const file = path.join(dir, "new-folder", "store.sqlite");
  try {
    const db = await openSqlite(file);
    const rows = new SqliteRows(() => Promise.resolve(db), true);
    await rows.write([{ op: "insert", table: "projects", row: { id: "p1", name: "Kept" } }]);
    assert.equal(await rows.bump("project_ref"), 1);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, "the file is readable by its owner only");
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700, "a folder the app creates is the owner's only");
      assert.equal(fs.statSync(`${file}-wal`).mode & 0o777, 0o600, "the write-ahead log holds the same data and has the same mode");
    }
    assert.equal(db.get<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode, "wal");
    assert.equal(db.get<{ synchronous: number }>("PRAGMA synchronous")?.synchronous, 2, "FULL: a commit waits for the disk");
    assert.equal(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema'")?.value, String(SCHEMA_VERSION));
    db.close();

    const again = await openSqlite(file);
    const rows2 = new SqliteRows(() => Promise.resolve(again), true);
    assert.deepEqual(await rows2.get("projects", "p1"), { id: "p1", name: "Kept" });
    assert.equal(await rows2.bump("project_ref"), 2, "a counter goes on from where it was");
    await rows2.writeAll("something_new", [{ id: "1" }]);
    again.close();

    const third = await openSqlite(file);
    const rows3 = new SqliteRows(() => Promise.resolve(third), true);
    assert.equal(await rows3.count("something_new"), 1, "a table outside the built-in list is found again after a restart");
    third.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sqlite file: a workspace file from the dashboard's old local version is refused and left byte for byte as it was", async () => {
  const dir = tmp();
  const file = path.join(dir, "phd.db");
  try {
    const old = await rawDb(file);
    old.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, created_at TEXT); INSERT INTO projects VALUES ('1', 'Old one', '2025-01-01');");
    old.close();
    fs.chmodSync(file, 0o644);
    const before = fs.readFileSync(file);
    await assert.rejects(openSqlite(file), /old local version.*left untouched.*PHD_SQLITE_FILE/s);
    assert.ok(fs.readFileSync(file).equals(before), "not one byte of the old file changed");
    assert.deepEqual(fs.readdirSync(dir), ["phd.db"], "no journal or log file was left beside it");
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o644, "its mode was not touched either");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sqlite file: a file written by a newer version is refused and left as it was", async () => {
  const dir = tmp();
  const file = path.join(dir, "store.sqlite");
  try {
    (await openSqlite(file)).close();
    const raw = await rawDb(file);
    raw.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'schema'`);
    raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    raw.close();
    const before = fs.readFileSync(file);
    await assert.rejects(openSqlite(file), /newer version.*left untouched/s);
    assert.ok(fs.readFileSync(file).equals(before));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sqlite file: one handle per file per process, and closing lets the next caller open it again", async () => {
  const dir = tmp();
  const file = path.join(dir, "store.sqlite");
  try {
    const [a, b] = await Promise.all([sharedSqlite(file), sharedSqlite(file)]);
    assert.equal(a, b, "two callers share one handle");
    const rows = new SqliteRows(() => sharedSqlite(file));
    await rows.write([{ op: "insert", table: "projects", row: { id: "p1" } }]);
    rows.close();                                  // not the owner: the shared handle stays open
    assert.equal(a.get<{ n: number }>('SELECT count(*) AS n FROM "r_projects"')?.n, 1);
    closeSharedSqlite();
    assert.throws(() => a.get("SELECT 1"), "the closed handle is really closed");
    const c = await sharedSqlite(file);
    assert.notEqual(c, a);
    assert.equal(await new SqliteRows(() => Promise.resolve(c)).count("projects"), 1);
    // a file that cannot be opened is not remembered as broken for ever
    const bad = path.join(dir, "old.db");
    const old = await rawDb(bad); old.exec("CREATE TABLE projects (id TEXT)"); old.close();
    await assert.rejects(sharedSqlite(bad), /old local version/);
    fs.rmSync(bad);
    assert.ok(await sharedSqlite(bad), "after the cause is removed, the same path opens");
  } finally { closeSharedSqlite(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sqlite file: a transaction that fails leaves nothing, and one inside another joins it", async () => {
  const db = await openSqlite(":memory:");
  try {
    assert.throws(() => db.tx(() => {
      db.run('INSERT INTO "r_cards" (id, data) VALUES (?, ?)', "t1", "{}");
      db.tx(() => db.run('INSERT INTO "r_cards" (id, data) VALUES (?, ?)', "t2", "{}"));
      throw new Error("stop");
    }), /stop/);
    assert.equal(db.get<{ n: number }>('SELECT count(*) AS n FROM "r_cards"')?.n, 0, "both inserts were undone");
    db.tx(() => db.run('INSERT INTO "r_cards" (id, data) VALUES (?, ?)', "t3", "{}"));
    assert.equal(db.get<{ n: number }>('SELECT count(*) AS n FROM "r_cards"')?.n, 1, "the handle is usable after a failed transaction");
  } finally { db.close(); }
});
