import { test } from "node:test";
import assert from "node:assert/strict";
import { laneForItem, countLanes, isBacklogLane } from "../src/lib/boardLanes";

/*
  Tests for WHERE work sits on a board.

  >>> WHY these: a task or bug that resolves to no lane doesn't error — it silently disappears
  from the board, which is the exact failure this feature exists to end (the user watched five of
  them vanish once already). The three ways it can happen are an item nobody has moved, an item
  whose lane was deleted, and a board with no backlog lane at all; none of them is reachable from
  a type error, so they are asserted here.
*/

const lanes = [
  { id: "c1", boardId: "b", title: "To do", position: 0, color: null, kind: null },
  { id: "c2", boardId: "b", title: "Working on it", position: 1, color: null, kind: null },
  { id: "c3", boardId: "b", title: "UAT", position: 2, color: null, kind: "uat" },
];

test("lane: an item that was never moved starts in the backlog", () => {
  assert.equal(laneForItem(lanes, null), "c1");
  assert.equal(laneForItem(lanes, undefined), "c1");
});

test("lane: an item that WAS moved stays where it was put", () => {
  assert.equal(laneForItem(lanes, "c2"), "c2");
});

test("lane: a lane that no longer exists falls back to the backlog, never nowhere", () => {
  // items carry no foreign key on purpose — a deleted lane must not delete the work with it
  assert.equal(laneForItem(lanes, "deleted-lane"), "c1");
});

test("lane: a board with no backlog lane still shows the item, in its first lane", () => {
  const odd = [{ id: "x", boardId: "b", title: "Shipped", position: 0, color: null, kind: null }];
  assert.equal(laneForItem(odd, null), "x", "work must land somewhere visible");
  assert.equal(laneForItem([], null), null, "…and only a board with no lanes at all gives up");
});

test("lane: the backlog is matched by title, tolerating 'todo' / 'To Do' / 'Backlog'", () => {
  ["To do", "todo", "To Do", "Backlog", "backlog"].forEach((t) => assert.ok(isBacklogLane(t), t));
  ["Testing", "Done", "UAT"].forEach((t) => assert.ok(!isBacklogLane(t), t));
});

test("counts: a lane's total is its cards PLUS the tasks and bugs in it", () => {
  // the bug this guards: counting only cards reported "0 in To do" while items were plainly there
  const cards = [{ columnId: "c1" }, { columnId: "c2" }, { columnId: "c2" }];
  const items = [{ columnId: "c1" }, { columnId: "c1" }, { columnId: "c2" }];
  const counts = countLanes(lanes, cards, items);
  assert.deepEqual(counts.map((c) => [c.title, c.cards, c.items, c.total]), [
    ["To do", 1, 2, 3],
    ["Working on it", 2, 1, 3],
    ["UAT", 0, 0, 0],
  ]);
});
