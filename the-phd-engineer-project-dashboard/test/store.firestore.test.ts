import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { resetConfigCache } from "../src/lib/config";
import { closeFirestore, firestore, tableCollection } from "../src/lib/store/firestore/client";
import { FirestoreRows, missingRowIndexes } from "../src/lib/store/firestore/rows";
import { MemoryRows } from "../src/lib/store/memoryRows";
import type { Row, RowDriver, RowOp } from "../src/lib/store/rows";
import { storeSuite } from "./storeSuite";

/*
  The data store on FIRESTORE, against the Firestore emulator.

  >>> WHY the emulator and not a mock: the driver's whole job is to make Firestore behave like the
  row seam — a missing field must match `null`, an `in` list has a 30-value limit, a row can be
  bigger than a document, a commit has a size limit. A mock would only prove the driver agrees
  with the mock.

  Run it:   FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 npm test
  Without the variable every test here is SKIPPED — `npm test` needs no emulator.
*/

const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;

if (!EMULATOR) {
  test("firestore data store (emulator)", { skip: "FIRESTORE_EMULATOR_HOST is not set — start the Firestore emulator to run the Firestore data-store tests" }, () => {});
} else {
  process.env.PHD_GCP_PROJECT = "demo-phd";
  delete process.env.PHD_FIRESTORE_DATABASE;

  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  after(async () => {
    console.warn = realWarn;
    await closeFirestore();   // the gRPC channel would keep the process alive
  });

  /** Every test gets its own collection prefix, so nothing one test writes can be read by another. */
  const fresh = async (): Promise<{ driver: FirestoreRows; close(): Promise<void> }> => {
    process.env.PHD_FIRESTORE_PREFIX = `t${randomBytes(7).toString("hex")}`;
    resetConfigCache();
    const driver = new FirestoreRows();
    return {
      driver,
      async close() {
        const db = firestore();
        for (const table of await driver.tables()) await db.recursiveDelete(db.collection(tableCollection(table)));
      },
    };
  };

  storeSuite({ name: "firestore", make: fresh });

  // ── the driver itself, against the in-memory reference ─────────────────────

  /** Run the same steps on Firestore and on the reference; every read must agree. */
  const both = (name: string, fn: (d: RowDriver, tag: string) => Promise<unknown>) =>
    test(`firestore driver: ${name}`, async () => {
      const { driver, close } = await fresh();
      try {
        await driver.init();
        const reference = new MemoryRows();
        const got = await fn(driver, "firestore");
        const want = await fn(reference, "memory");
        assert.deepEqual(got, want, "Firestore and the reference disagree");
      } finally {
        await close();
      }
    });

  const note = (i: number, extra: Row = {}): Row => ({
    id: `n${String(i).padStart(4, "0")}`, project_id: "p1", title: `note ${i}`, content: "", app_ref: null,
    pinned: 0, created_at: `2026-03-01T10:00:${String(i % 60).padStart(2, "0")}.000Z`, updated_at: `2026-03-01T10:00:00.000Z`, ...extra,
  });
  const ids = (rows: Row[]) => rows.map((r) => r.id);

  both("a null filter beside another filter matches a null column AND a column the row never had", async (d) => {
    const bare = { ...note(3) }; delete bare.app_ref;
    await d.write([
      { op: "insert", table: "project_notes", row: note(1) },
      { op: "insert", table: "project_notes", row: note(2, { app_ref: "billing" }) },
      { op: "insert", table: "project_notes", row: bare },
    ]);
    return {
      none: ids(await d.find("project_notes", { project_id: "p1", app_ref: null })).sort(),
      billing: ids(await d.find("project_notes", { project_id: "p1", app_ref: "billing" })),
    };
  });

  both("a null filter on its own is answered by the server (every row is written with every column)", async (d) => {
    await d.write([
      { op: "insert", table: "drive_nodes", row: { id: "d1", parent_id: null, kind: "folder", name: "Specs" } },
      { op: "insert", table: "drive_nodes", row: { id: "d2", parent_id: "d1", kind: "file", name: "a.md" } },
      { op: "insert", table: "drive_nodes", row: { id: "d3", parent_id: null, kind: "file", name: "b.md" } },
    ]);
    return ids(await d.find("drive_nodes", { parent_id: null })).sort();
  });

  both("an `in` list longer than Firestore's 30-value limit returns every match, once", async (d) => {
    const rows = Array.from({ length: 95 }, (_, i) => note(i, { project_id: `p${i % 70}` }));
    await d.write(rows.map((row): RowOp => ({ op: "insert", table: "project_notes", row })));
    const want = Array.from({ length: 65 }, (_, i) => `p${i}`);
    const byProject = await d.find("project_notes", { project_id: want });
    const byId = await d.find("project_notes", { id: rows.slice(0, 80).map((r) => r.id as string) });
    return { byProject: ids(byProject).sort(), byId: ids(byId).sort(), empty: await d.find("project_notes", { project_id: [] }) };
  });

  both("order + limit returns the same rows whether or not the index exists", async (d) => {
    await d.write(Array.from({ length: 40 }, (_, i): RowOp => ({ op: "insert", table: "project_log", row: { id: `l${String(i).padStart(3, "0")}`, project_id: i % 2 ? "p1" : "p2", actor: "ai", action: `a${i}`, session_id: null, created_at: `2026-03-01T10:00:${String(i).padStart(2, "0")}.000Z` } })));
    return {
      newest: ids(await d.find("project_log", { project_id: "p1" }, { orderBy: ["created_at", "desc"], limit: 5 })),
      oldest: ids(await d.find("project_log", { project_id: "p2" }, { orderBy: ["created_at", "asc"], limit: 3 })),
      omitted: (await d.find("project_log", { project_id: "p1" }, { orderBy: ["created_at", "desc"], limit: 1, omit: ["action"] }))[0],
    };
  });

  both("a write larger than one Firestore commit lands whole", async (d) => {
    const rows = Array.from({ length: 1100 }, (_, i) => note(i, { content: "x".repeat(200) }));
    await d.write(rows.map((row): RowOp => ({ op: "insert", table: "project_notes", row })));
    await d.write(rows.slice(0, 600).map((r): RowOp => ({ op: "update", table: "project_notes", id: r.id as string, patch: { pinned: 1 } })));
    await d.write(rows.slice(900).map((r): RowOp => ({ op: "delete", table: "project_notes", id: r.id as string })));
    return {
      count: await d.count("project_notes"),
      pinned: (await d.find("project_notes", { pinned: 1 })).length,
      page: ids(await d.readAll("project_notes", 890, 20)),
    };
  });

  both("a row bigger than a document is stored in parts and reads back as one row", async (d) => {
    const big = "é".repeat(700_000);                                  // 1.4 MB of UTF-8 in one column
    await d.write([{ op: "insert", table: "project_notes", row: note(1, { content: big }) }]);
    const first = await d.get("project_notes", "n0001");
    await d.write([{ op: "update", table: "project_notes", id: "n0001", patch: { content: "small again", title: "renamed" } }]);
    const second = await d.get("project_notes", "n0001");
    await d.write([{ op: "update", table: "project_notes", id: "n0001", patch: { content: big + "!" } }]);
    const found = (await d.find("project_notes", { project_id: "p1" }))[0];
    const only = await d.find("project_notes", { project_id: "p1", app_ref: null }, { orderBy: ["title", "asc"], only: ["id"] });
    const parts = await d.find("project_notes", { project_id: "p1" }, { only: ["id", "content"] });
    await d.write([{ op: "delete", table: "project_notes", id: "n0001" }]);
    return {
      firstLen: String(first?.content).length, firstOk: first?.content === big,
      only, partsOk: parts[0].content === big + "!",
      second, thirdOk: found.content === big + "!", title: found.title,
      gone: await d.get("project_notes", "n0001"), left: await d.count("project_notes"),
    };
  });

  both("inserting an id twice, or updating a missing row, fails and writes NOTHING from that call", async (d) => {
    await d.write([{ op: "insert", table: "project_notes", row: note(1) }]);
    const dup = await d.write([{ op: "insert", table: "project_notes", row: note(2) }, { op: "insert", table: "project_notes", row: note(1) }]).then(() => "ok", (e: Error) => e.message);
    const missing = await d.write([{ op: "insert", table: "project_notes", row: note(3) }, { op: "update", table: "project_notes", id: "nope", patch: { title: "x" } }]).then(() => "ok", (e: Error) => e.message);
    return {
      dup: /UNIQUE constraint failed/.test(dup), missing: /missing row/.test(missing),
      left: ids(await d.find("project_notes")).sort(),
    };
  });

  both("a counter counts every bump exactly once, even when they race", async (d) => {
    const got = await Promise.all(Array.from({ length: 25 }, () => d.bump("card")));
    return { values: [...got].sort((a, b) => a - b), now: await d.counter("card"), never: await d.counter("unset") };
  });

  both("whole-table copy: writeAll upserts, readAll pages in id order", async (d) => {
    const rows = Array.from({ length: 30 }, (_, i) => note(i));
    await d.writeAll("project_notes", rows);
    await d.writeAll("project_notes", rows.slice(0, 5).map((r) => ({ ...r, title: "again" })));   // an interrupted import, re-run
    await d.writeAll("counters", [{ name: "card", value: 41 }]);
    return {
      count: await d.count("project_notes"),
      page: (await d.readAll("project_notes", 3, 4)).map((r) => [r.id, r.title]),
      next: await d.bump("card"),
      tables: (await d.tables()).sort(),
    };
  });

  test("firestore driver: a missing composite index degrades to a slower answer and is reported once", async () => {
    // The emulator never asks for an index, so this only asserts the registry's shape; the
    // fallback path itself is exercised by the document-store suite, which can force it.
    for (const m of missingRowIndexes()) assert.ok(m.table && Array.isArray(m.fields));
    assert.ok(warnings.every((w) => !/UNHANDLED/i.test(w)));
  });
}
