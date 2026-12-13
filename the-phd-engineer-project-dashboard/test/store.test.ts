import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryRows } from "../src/lib/store/memoryRows";
import { restorableTables, retiredFeatureOf, withoutRetiredColumns } from "../src/lib/store/rawRows";
import { cardEditNote } from "../src/lib/store/types";
import { compareCells, rowMatches, sortRows } from "../src/lib/store/rows";
import { storeSuite } from "./storeSuite";

/*
  The data store on the IN-MEMORY driver — runs everywhere, needs nothing.
  The same suite runs on Firestore in store.firestore.test.ts (see storeSuite.ts for why).
*/

storeSuite({
  name: "memory",
  async make() { return { driver: new MemoryRows(), close: async () => {} }; },
});

// ── the pure rules the store leans on ────────────────────────────────────────

test("replay: parents go in before children, and a retired table is left out", () => {
  const snapshot = { flows: [{}], cards: [{}], projects: [{}], boards: [{}], board_columns: [{}] };
  assert.deepEqual(restorableTables(snapshot), ["projects", "boards", "board_columns", "cards"]);
});

test("replay: a table the order list has never heard of is still restored, last", () => {
  assert.deepEqual(restorableTables({ something_new: [{}], projects: [{}] }), ["projects", "something_new"]);
});

test("replay: only an entry that is NOTHING BUT a removed feature is refused", () => {
  assert.equal(retiredFeatureOf({ flows: [{}] }), "Mind-maps");
  assert.equal(retiredFeatureOf({ projects: [{}], flows: [{}] }), null, "a project that merely had mind-maps restores");
  assert.equal(retiredFeatureOf({}), null, "an empty snapshot is not a removed feature");
});

test("replay: a retired column is dropped from the row it rode in on, and nothing else is", () => {
  const row = { id: "1", name: "n", dep_flow_id: "f", structure_json: "{}" };
  assert.deepEqual(withoutRetiredColumns("projects", row), { id: "1", name: "n" });
  assert.deepEqual(withoutRetiredColumns("cards", row), row, "only the table that had the column loses it");
});

test("cardEditNote: what changed is named; re-saving the same values writes no history", () => {
  const cur = { title: "t", body: null, tags: [], priority: null, appRef: "billing", kind: null };
  assert.equal(cardEditNote(cur, { appRef: "stock" }), "Edited app");
  assert.equal(cardEditNote(cur, { kind: "bug", title: "t2" }), "Edited title, kind");
  assert.equal(cardEditNote(cur, { appRef: "billing", kind: null, title: "t" }), null);
  assert.equal(cardEditNote({ ...cur, appRef: null }, { appRef: null }), null, "null app → null app is not a change");
});

test("rows: one ordering for every driver — nulls first, numbers before strings, id breaks ties", () => {
  assert.ok(compareCells(null, 0) < 0 && compareCells(2, 10) < 0 && compareCells(10, "2") < 0 && compareCells("B", "a") < 0);
  const rows = [{ id: "b", n: 1 }, { id: "a", n: 1 }, { id: "c", n: null }];
  assert.deepEqual(sortRows(rows, ["n", "asc"]).map((r) => r.id), ["c", "a", "b"]);
  assert.deepEqual(sortRows(rows, ["n", "desc"]).map((r) => r.id), ["a", "b", "c"], "the tie-break stays ascending so paging is stable");
  assert.deepEqual(rows.map((r) => r.id), ["b", "a", "c"], "sorting never mutates its input");
});

test("rows: a filter value of null matches a missing column as well as an explicit null", () => {
  assert.ok(rowMatches({ id: "1" }, { app_ref: null }));
  assert.ok(rowMatches({ id: "1", app_ref: null }, { app_ref: null }));
  assert.ok(!rowMatches({ id: "1", app_ref: "x" }, { app_ref: null }));
  assert.ok(rowMatches({ id: "1", k: "b" }, { k: ["a", "b"] }) && !rowMatches({ id: "1", k: "c" }, { k: ["a", "b"] }));
  assert.ok(!rowMatches({ id: "1" }, { k: [] }), "an empty list matches nothing");
});
