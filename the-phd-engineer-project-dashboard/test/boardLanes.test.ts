import { test } from "node:test";
import assert from "node:assert/strict";
import { backlogLane, countLanes, doneLane, isBacklogLane, isOpen } from "../src/lib/boardLanes";

/*
  Tests for WHERE work sits on a board, and what counts as still open.

  >>> WHY these: "open" has one definition — work outside UAT and Done — and the
  home page, the briefing and the project context all trust it. Get it wrong and nothing errors:
  finished work is simply reported as waiting, or waiting work as finished.
*/

const lanes = [
  { id: "c1", boardId: "b", title: "To do", position: 0, color: null, kind: null },
  { id: "c2", boardId: "b", title: "Working on it", position: 1, color: null, kind: null },
  { id: "c3", boardId: "b", title: "Done", position: 2, color: null, kind: null },
];

test("lane: new work goes to the backlog, matched by title — 'todo' / 'To Do' / 'Backlog'", () => {
  ["To do", "todo", "To Do", "Backlog", "backlog"].forEach((t) => assert.ok(isBacklogLane(t), t));
  ["Testing", "Done", "UAT"].forEach((t) => assert.ok(!isBacklogLane(t), t));
  assert.equal(backlogLane(lanes)?.id, "c1");
});

test("lane: a board with no backlog lane still takes new work, in its first lane", () => {
  const odd = [{ id: "x", boardId: "b", title: "Shipped", position: 0, color: null, kind: null }];
  assert.equal(backlogLane(odd)?.id, "x", "work must land somewhere visible");
  assert.equal(backlogLane([]), null, "…and only a board with no lanes at all gives up");
});

test("open: a card is open until it reaches the LAST lane", () => {
  assert.equal(doneLane(lanes)?.id, "c3");
  assert.ok(isOpen(lanes, "c1") && isOpen(lanes, "c2"));
  assert.ok(!isOpen(lanes, "c3"));
});

test("open: a one-lane board has no 'done' — everything on it is still open", () => {
  const one = [lanes[0]];
  assert.equal(doneLane(one), null);
  assert.ok(isOpen(one, "c1"), "a fresh one-lane board must not report its work as finished");
});

test("open: review and history stay visible while only active work counts", () => {
  const review = { ...lanes[1], id: "review", title: "Owner review", kind: "uat" };
  const columns = [lanes[0], lanes[1], { ...lanes[1], id: "testing", title: "Testing" }, review, lanes[2]];
  const bug = { columnId: "testing", kind: "bug" as const };
  const cards = [...Array.from({ length: 14 }, () => ({ columnId: "c3", kind: "task" as const })), bug];
  const open = () => cards.filter((c) => isOpen(columns, c.columnId));
  assert.deepEqual(open(), [bug]);
  bug.columnId = "review";
  assert.equal(open().length, 0);
  assert.deepEqual(countLanes(columns, cards).map(c => c.total), [0, 0, 0, 1, 14]);
  bug.columnId = "c2";
  assert.deepEqual(open(), [bug]);
  assert.equal(isOpen([{ ...review, title: "UAT", kind: null }, lanes[2]], "review"), false);
});

test("counts: per lane, with how many are tagged task and bug", () => {
  const cards = [
    { columnId: "c1", kind: "bug" as const }, { columnId: "c1", kind: "task" as const }, { columnId: "c1", kind: null },
    { columnId: "c2", kind: "bug" as const },
  ];
  assert.deepEqual(countLanes(lanes, cards).map((c) => [c.title, c.total, c.tasks, c.bugs]), [
    ["To do", 3, 1, 1],
    ["Working on it", 1, 0, 1],
    ["Done", 0, 0, 0],
  ]);
});
