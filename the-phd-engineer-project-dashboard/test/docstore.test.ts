import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { applyDocQuery, checkQuery, parseColl, assertDocId } from "../src/lib/store/docs";
import { conformance } from "./docstoreConformance";

/*
  The DocStore helpers, plus the conformance suite (docstoreConformance.ts) run against the
  in-memory reference adapter. The Firestore adapter runs the same suite in
  docstore.firestore.test.ts, and is compared query-by-query against this reference there.
*/

test("docs helpers: grammar and query validation", () => {
  assert.deepEqual(parseColl("users"), { name: "users", partition: null });
  assert.deepEqual(parseColl("claudeTurns/0b5c-11"), { name: "claudeTurns", partition: "0b5c-11" });
  assert.throws(() => parseColl("users/"));
  assert.throws(() => parseColl("/x"));
  assert.throws(() => parseColl("a/b/c"));
  assert.throws(() => assertDocId("__reserved__"));
  assert.equal(assertDocId("a.b_c-1"), "a.b_c-1");
  assert.throws(() => checkQuery({ where: [["id", "==", "x"]] }), /invalid query field/);
  assert.throws(() => checkQuery({ where: [["a", "<", null]] }));
  assert.doesNotThrow(() => checkQuery({ where: [["a", "==", 1], ["b", ">=", "x"]], orderBy: ["b", "desc"], limit: 10 }));
});

test("docs helpers: applyDocQuery never mutates its input", () => {
  const rows = [{ id: "b", n: 2 }, { id: "a", n: 1 }];
  const out = applyDocQuery(rows, { orderBy: ["n", "asc"] });
  assert.deepEqual(out.map((r) => r.id), ["a", "b"]);
  assert.deepEqual(rows.map((r) => r.id), ["b", "a"]);
});

conformance({
  name: "memory",
  async make() {
    return { docs: new MemoryDocStore(), close: async () => {} };
  },
});
