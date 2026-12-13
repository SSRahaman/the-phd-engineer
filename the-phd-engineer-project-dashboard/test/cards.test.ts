import { test } from "node:test";
import assert from "node:assert/strict";
import { cardEditNote } from "../src/lib/store/types";
import { SQLITE_SCHEMA, SQLITE_MIGRATIONS } from "../src/lib/store/schema";

/*
  Tests for a card's APP SCOPE — the field that says which app of a Frappe bench a card's work
  is in (`cards.app_ref`).

  >>> WHY these two and not more: they are the pure halves of the feature, and each guards a bug
  that has actually happened here. (1) A column added to the DDL but NOT to SQLITE_MIGRATIONS
  never reaches a database created earlier — `project_notes.app_ref` shipped that way and no
  existing workspace ever grew the column. (2) `cardEditNote` decides whether an edit is written
  to the card's history at all, so a field it doesn't know about changes silently — and a no-op
  save must still write nothing.

  Everything else about the field (both adapters' SQL, the routes, the board UI) needs a running
  store or a browser, which this suite deliberately doesn't have — see test/pure.test.ts.
*/

const cardsDdl = SQLITE_SCHEMA.match(/CREATE TABLE IF NOT EXISTS cards[\s\S]*?\);/)?.[0] ?? "";

test("schema: cards.app_ref is in the DDL *and* in the migrations", () => {
  // the project_notes mistake: DDL-only, so no existing database ever grew the column
  assert.match(cardsDdl, /app_ref\s+TEXT/, "a fresh install must create cards.app_ref");
  assert.ok(
    SQLITE_MIGRATIONS.includes("ALTER TABLE cards ADD COLUMN app_ref TEXT"),
    "an existing database must be migrated to cards.app_ref",
  );
});

test("schema: app_ref is nullable — no app means the bench itself, not a missing value", () => {
  assert.doesNotMatch(cardsDdl, /app_ref\s+TEXT\s+NOT NULL/, "NULL is the bench itself");
});

test("cardEditNote: changing the app is recorded in the card's history", () => {
  const cur = { title: "t", body: null, tags: [], priority: null, appRef: null };
  assert.equal(cardEditNote(cur, { appRef: "yoddha" }), "Edited app");
  assert.equal(cardEditNote({ ...cur, appRef: "yoddha" }, { appRef: null }), "Edited app", "clearing it counts too");
});

test("cardEditNote: re-saving the same app writes no history", () => {
  const cur = { title: "t", body: null, tags: [], priority: null, appRef: "yoddha" };
  assert.equal(cardEditNote(cur, { appRef: "yoddha" }), null, "a no-op edit must record nothing");
  assert.equal(cardEditNote(cur, {}), null, "and an untouched app must not look like a change");
});
