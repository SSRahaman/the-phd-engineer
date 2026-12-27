import { test } from "node:test";
import assert from "node:assert/strict";
import { RowStore } from "../src/lib/store/rowStore";
import { MemoryRows } from "../src/lib/store/memoryRows";
import { withLive, LIVE_METHODS, QUIET_MUTATIONS } from "../src/lib/store/liveWrap";
import { subscribe, type LiveEvent } from "../src/lib/live";

/*
  The live wrapper: a mutation cannot happen without its event.

  >>> WHY the first test: the wrapper works from a TABLE of method names. A new mutating method
  that nobody adds to the table would write data and tell no other device — a bug with no error
  and no symptom on the machine that made the change. This test fails the build instead.
*/

const READS = /^(list|get|find|count|search|resolve|drive(Path|Subtree)|ping|raw(Tables|Read|Count))/;

test("live: every mutating store method is in the table (or deliberately quiet)", () => {
  const methods = Object.getOwnPropertyNames(RowStore.prototype).filter((m) => m !== "constructor" && typeof (RowStore.prototype as unknown as Record<string, unknown>)[m] === "function");
  const publicMutators = methods.filter((m) => !READS.test(m) && !QUIET_MUTATIONS.includes(m));
  // private helpers are also on the prototype — they are never called from outside, so only
  // the DataStore-shaped names matter: verbs a route would call
  const verbs = publicMutators.filter((m) => /^(create|update|delete|add|set|save|move|rename|upsert|revive|restore|purge|empty|revoke|forget)[A-Z]/.test(m));
  const missing = verbs.filter((m) => !LIVE_METHODS.includes(m));
  assert.deepEqual(missing, [], "these methods change data but publish no live event");
  assert.deepEqual(LIVE_METHODS.filter((m) => !methods.includes(m)), [], "the table names a method the store does not have");
});

test("live: a mutation publishes its area, action and project; a read publishes nothing", async () => {
  const store = withLive(new RowStore(new MemoryRows()));
  await store.init();
  const seen: LiveEvent[] = [];
  const stop = subscribe((ev) => seen.push(ev));
  try {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    assert.deepEqual(seen.map((e) => [e.area, e.action, e.projectId]), [["projects", "create", p.id]]);
    seen.length = 0;

    const board = (await store.getBoard((await store.listBoards(p.id))[0].id))!;
    assert.equal(seen.length, 0, "reads are silent");
    const card = await store.createCard({ columnId: board.columns[0].id, title: "x", by: "ai" });
    await store.moveCard(card.id, board.columns[1].id, 0, { by: "ai" });
    await store.addMemory({ projectId: p.id, content: "note", author: "ai" });
    assert.deepEqual(seen.map((e) => [e.area, e.action, e.entityId, e.by]), [
      ["cards", "create", card.id, "ai"],
      ["cards", "move", card.id, null],
      ["memory", "create", seen[2]?.entityId, "ai"],
    ]);
    assert.equal(seen[2].projectId, p.id);
    seen.length = 0;

    await store.deleteCard(card.id);
    assert.deepEqual(seen.map((e) => e.area), ["cards", "trash"], "a delete that fills the bin says so too");
    seen.length = 0;
    await store.restoreTrash((await store.listTrash())[0].id);
    assert.deepEqual(seen.map(e => e.area), ["trash", "cards"]);
    assert.equal(seen[1].action, "restore");
    assert.equal(seen[1].entityId, card.id);
    assert.equal(seen[1].projectId, p.id);
    seen.length = 0;
    await assert.rejects(store.createProject({ name: "Atlas", slug: "atlas" }));
    assert.equal(seen.length, 0, "a failed mutation publishes nothing");
  } finally { stop(); }
});
