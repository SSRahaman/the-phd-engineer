import { test } from "node:test";
import assert from "node:assert/strict";
import { Timestamp } from "@google-cloud/firestore";
import { FirestoreRows } from "../src/lib/store/firestore/rows";
import { RowStore } from "../src/lib/store/rowStore";
import { standInForFirestore, type FirestoreStandIn } from "./firestoreStandIn";
import type { Row, RowOp } from "../src/lib/store/rows";

/*
  Board lists that the server keeps in memory (src/lib/store/firestore/kept.ts).

  The promise under test: a kept answer is as true as a query sent at that moment, on every server,
  and a second look at a large board costs a few reads. Two servers here are two drivers over one
  stand-in, because each process has a memory of its own.
*/

const ONLY = ["id", "column_id", "title", "position"];
const card = (id: string, lane: string, title = id): Row => ({ id, column_id: lane, title, position: 0, body: "text " + id });
const insert = (r: Row): RowOp => ({ op: "insert", table: "cards", row: r });
const list = (d: FirestoreRows, ...lanes: string[]) => d.find("cards", { column_id: lanes }, { only: ONLY, keep: true });
const names = (rows: Row[]) => rows.map((r) => `${r.column_id}/${r.title}`).sort();
async function costs(db: FirestoreStandIn, f: () => Promise<unknown>) { const before = db.reads; await f(); return db.reads - before; }

async function servers(cards: Row[]) {
  const db = standInForFirestore(), one = new FirestoreRows(), two = new FirestoreRows();
  await one.write(cards.map(insert));
  db.pass(5 * 60_000); // the writes above are long past
  return { db, one, two };
}

const board = (n: number) => Array.from({ length: n }, (_, i) => card(`c${i}`, i < 20 ? "todo" : "uat"));
const move = (id: string, lane: string): RowOp => ({ op: "update", table: "cards", id, patch: { column_id: lane } });

test("a large board is read once, and after that only what changed", async () => {
  const { db, one, two } = await servers(board(1300));
  assert.equal(await costs(db, () => list(one, "todo", "uat")), 1300);
  assert.equal(await costs(db, () => list(one, "todo", "uat")), 3, "nothing changed: one for the question, two for the count");
  await two.write([{ op: "update", table: "cards", id: "c5", patch: { title: "renamed elsewhere", column_id: "uat" } }]);
  assert.equal(await costs(db, async () => assert.ok(names(await list(one, "todo", "uat")).includes("uat/renamed elsewhere"))), 3);
  assert.equal(await costs(db, () => list(one, "todo")), 2, "one lane of a board already held needs no full read");
});

test("the board screen asks for its cards this way", async () => {
  const { db, one } = await servers([]), store = new RowStore(one);
  const p = await store.createProject({ name: "Bench", slug: "bench" });
  const b = (await store.listBoards(p.id))[0].id, lanes = await store.listColumns(b);
  for (let i = 0; i < 40; i++) await store.createCard({ columnId: lanes[i % 5].id, title: "Card " + i, body: "long text" });
  db.pass(5 * 60_000);
  const first = await store.getBoardInfo(b);
  let again;
  assert.equal(await costs(db, async () => { again = await store.getBoardInfo(b); }), 1 + 5 + 2, "the board, its lanes, and two for the cards");
  assert.deepEqual(again, first);
  assert.deepEqual(first!.cards.map((c) => c.title).sort(), (await store.getBoard(b))!.cards.map((c) => c.title).sort());
});

test("the list of a project's pages is kept too, whoever writes a page", async () => {
  const { db, one, two } = await servers([]), store = new RowStore(one), elsewhere = new RowStore(two);
  const p = await store.createProject({ name: "Bench", slug: "bench" }), other = await store.createProject({ name: "Other", slug: "other" });
  const page = (projectId: string, i: number, appRef?: string) => store.createDoc({ projectId, kind: i % 2 ? "dev" : "user", title: "Page " + i, content: "long text", appRef });
  const pages = []; for (let i = 0; i < 40; i++) pages.push(await page(p.id, i));
  await page(p.id, 40, "sales_app"); await page(other.id, 41);
  db.pass(5 * 60_000);
  const titles = async (kind?: "dev" | "user", app?: string) => (await store.listDocInfo(p.id, kind, app)).map((d) => d.title);
  assert.equal(await costs(db, async () => assert.equal((await titles()).length, 40)), 41, "the first time, every page of the project");
  assert.equal(await costs(db, async () => assert.equal((await titles()).length, 40)), 2, "then one for the question and one for the count");
  await elsewhere.updateDoc(pages[3].id, { title: "Renamed elsewhere" });
  await elsewhere.deleteDoc(pages[4].id);
  const now = await titles();
  assert.ok(now.includes("Renamed elsewhere") && !now.includes("Page 3") && !now.includes("Page 4"));
  assert.deepEqual([(await titles("dev")).length, (await titles("user")).length, await titles(undefined, "sales_app")], [20, 19, ["Page 40"]]);
  assert.deepEqual(await titles("user"), (await store.listDocs(p.id, "user")).map((d) => d.title), "in the order of the full list");
  assert.ok(!("content" in (await store.listDocInfo(p.id))[0]));
});

test("the whole cards of a project's snapshot are kept too, a very long description among them", async () => {
  const { db, one, two } = await servers([]), store = new RowStore(one), elsewhere = new RowStore(two);
  const p = await store.createProject({ name: "Bench", slug: "bench" });
  const b = (await store.listBoards(p.id))[0].id, [todo, , , , done] = await store.listColumns(b);
  const cards = []; for (let i = 0; i < 40; i++) cards.push(await store.createCard({ columnId: done.id, title: "Card " + i, body: i % 9 ? "text " + i : null }));
  await store.updateCard(cards[7].id, { body: "x".repeat(800_000) }); // too long for the row, so it lies beside it
  db.pass(5 * 60_000);
  const kept = () => store.getBoard(b, { keep: true });
  assert.deepEqual(await kept(), await store.getBoard(b));
  assert.equal(await costs(db, kept), 1 + 5 + 2, "the board, its lanes, and two for the cards");
  await elsewhere.updateCard(cards[7].id, { body: "short again" }); await elsewhere.updateCard(cards[8].id, { body: "y".repeat(900_000) });
  await elsewhere.moveCard(cards[9].id, todo.id, 0); await elsewhere.deleteCard(cards[10].id);
  assert.deepEqual(await kept(), await store.getBoard(b), "whatever another server has changed");
});

test("a server holds ten million characters of one kind of list, and starts again with what is asked for", async () => {
  const rows = (lane: string, n: number, chars: number) => Array.from({ length: n }, (_, i) => ({ ...card(lane + i, lane), body: "x".repeat(chars) }));
  const { db, one } = await servers([...rows("long", 16, 600_000), ...rows("short", 12, 40_000)]);
  const whole = (lane: string) => costs(db, () => one.find("cards", { column_id: [lane] }, { only: [...ONLY, "body"], keep: true }));
  assert.deepEqual([await whole("long"), await whole("short"), await whole("short")], [16, 1 + 1 + 12, 12], "with the second list it is over the limit, and lets go of both");
  assert.equal(await whole("short"), 2, "the one that is asked for is kept again");
});

test("a card that leaves for a lane nobody asked for costs one row, not a full read", async () => {
  const { db, one, two } = await servers(board(300));
  await list(one, "todo", "uat");
  await two.write([move("c1", "done")]);
  assert.equal(await costs(db, async () => assert.equal((await list(one, "todo", "uat")).length, 299)), 2);
});

test("a deleted card is gone at once, and only its own lanes are read again", async () => {
  const { db, one, two } = await servers([...board(300), card("other", "x")]);
  await list(one, "todo", "uat", "x");
  await two.write([{ op: "delete", table: "cards", id: "c2" }]);
  assert.equal(await costs(db, async () => assert.ok(!names(await list(one, "todo")).includes("todo/c2"))), 1 + 1 + 19);
  assert.equal(await costs(db, () => list(one, "uat", "x")), 2, "the other lanes were kept");
});

test("people who arrive together share one full read", async () => {
  const { db, one } = await servers(board(300));
  assert.ok(await costs(db, () => Promise.all(Array.from({ length: 6 }, () => list(one, "todo", "uat")))) <= 302);
});

test("when the short question fails everyone asks as if there were no kept list, and the log says so", async (t) => {
  const { db, one } = await servers(board(30)), log = t.mock.method(console, "warn", () => {});
  await list(one, "todo", "uat");
  const ask = db.runTransaction;
  db.runTransaction = async () => { throw Object.assign(new Error("connection reset"), { code: 14 }); };
  assert.deepEqual((await Promise.all([list(one, "todo"), list(one, "todo", "uat")])).map((rows) => rows.length), [20, 30]);
  assert.match(String(log.mock.calls[0]?.arguments[0]), /cards.*connection reset/s);
  db.runTransaction = ask;
  assert.equal(await costs(db, () => list(one, "todo", "uat")), 2, "and the next one is short again");
});

test("a question that hangs is given up after ten seconds, for its readers and for the ones behind it", async (t) => {
  const { db, one } = await servers(board(30));
  t.mock.method(console, "warn", () => {});
  await list(one, "todo");
  const ask = db.runTransaction, answers: number[] = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  db.runTransaction = () => new Promise(() => {});
  const all = [list(one, "todo").then((rows) => { answers.push(rows.length); })];
  await new Promise(setImmediate);
  db.runTransaction = ask;
  all.push(list(one, "todo").then((rows) => { answers.push(rows.length); }));
  await new Promise(setImmediate);
  assert.deepEqual(answers, [], "the second waits its turn");
  t.mock.timers.tick(10_000);
  await Promise.all(all);
  assert.deepEqual(answers, [20, 20]);
});

test("a write that needs more than a minute to become visible is still found", async () => {
  const { db, one, two } = await servers(board(30));
  await list(one, "todo");
  let finish = () => {};
  db.pause = (what) => (what === "commit" ? new Promise((go) => { finish = go; }) : Promise.resolve());
  const slow = two.write([{ op: "update", table: "cards", id: "c3", patch: { title: "slow" } }]);
  await new Promise(setImmediate);
  db.pass(100_000);
  await list(one, "todo");
  finish(); await slow;
  assert.ok(names(await list(one, "todo")).includes("todo/slow"));
});

test("a card that moves while the lanes of many boards are read is not lost", async () => {
  const lanes = Array.from({ length: 40 }, (_, i) => "lane" + i);
  const { db, one, two } = await servers(lanes.map((l, i) => card("c" + i, l)));
  let asked = 0;
  db.pause = async (what) => {
    if (what !== "query" || ++asked !== 2) return;
    db.pause = async () => {};
    await two.write([move("c35", "lane3")]); // from a lane of the second query into one of the first, which has answered
  };
  assert.equal((await list(one, ...lanes)).filter((r) => r.id === "c35").length, 1);
});

test("when a deletion asks for a full reading and that fails, the next question still finds everything", async (t) => {
  const { db, one, two } = await servers(board(60));
  t.mock.method(console, "warn", () => {});
  await list(one, "todo", "uat");
  await two.write([{ op: "delete", table: "cards", id: "c2" }, { op: "update", table: "cards", id: "c30", patch: { title: "renamed" } }]);
  db.pass(5 * 60_000);
  let asked = 0;
  db.pause = async () => { if (++asked === 3) throw Object.assign(new Error("connection reset"), { code: 14 }); };
  assert.ok(!names(await list(one, "todo")).includes("todo/c2"), "the ordinary query answered");
  assert.ok(names(await list(one, "uat")).includes("uat/renamed"), "what the failed look had seen is asked for again");
});

test("a full reading of one lane says nothing about the others", async () => {
  const { db, one, two } = await servers(board(60));
  await list(one, "todo", "uat");
  await two.write([{ op: "delete", table: "cards", id: "c2" }]);
  let asked = 0;
  db.pause = async (what) => {
    if (what !== "query" || ++asked !== 3) return; // both questions are answered, and now the lane is read in full
    db.pause = async () => {};
    await two.write([{ op: "update", table: "cards", id: "c30", patch: { title: "renamed meanwhile" } }]);
    db.pass(5 * 60_000);
  };
  await list(one, "todo");
  assert.ok(names(await list(one, "uat")).includes("uat/renamed meanwhile"));
});

test("a day of looks costs a few reads each, and a write that leaves no time is seen after twelve hours", async (t) => {
  const { db, one } = await servers(board(30));
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await list(one, "todo");
  const path = "phd_cards/c3", doc = db.docs.get(path)!;
  db.docs.set(path, { ...doc, data: { ...doc.data, title: "typed in the console" } });
  assert.ok(!names(await list(one, "todo")).includes("todo/typed in the console"), "nothing tells the server");
  now += 12 * 3_600_000 - 1;
  assert.equal(await costs(db, () => list(one, "todo")), 2, "the list is not read in full before that");
  now += 2;
  assert.ok(names(await list(one, "todo")).includes("todo/typed in the console"));
});

test("more lanes than one query takes, and only the columns asked for", async () => {
  const lanes = Array.from({ length: 70 }, (_, i) => "lane" + i);
  const { db, one } = await servers(lanes.map((l, i) => card("c" + i, l)));
  assert.equal((await list(one, ...lanes)).length, 70);
  assert.equal(await costs(db, async () => assert.equal((await list(one, ...lanes)).length, 70)), 1 + 3);
  assert.deepEqual(Object.keys((await list(one, "lane1"))[0]).sort(), [...ONLY].sort());
});

test("the time Firestore took a write in stays inside the driver", async () => {
  const { db, one } = await servers([card("c1", "todo")]);
  const big = "x".repeat(800_000);
  await one.write([{ op: "update", table: "cards", id: "c1", patch: { body: big } }]); // re-packs the row
  await one.writeAll("cards", [{ ...card("c2", "todo"), _at: "from a file" }]);
  for (const id of ["c1", "c2"]) assert.ok(db.docs.get("phd_cards/" + id)!.data._at instanceof Timestamp, "a time, which a query can compare");
  const rows = [await one.get("cards", "c1"), ...(await one.find("cards")), ...(await one.readAll("cards", 0, 9)), ...(await one.readAfter("cards", null, 9)), ...(await list(one, "todo"))];
  assert.equal(rows.length, 9);
  for (const r of rows) assert.ok(!("_at" in r!), JSON.stringify(Object.keys(r!)));
  await one.write([{ op: "insert", table: "boards", row: { id: "b1", title: "Board" } }]);
  assert.ok(!("_at" in db.docs.get("phd_boards/b1")!.data), "only where a list is kept");
});

test("a walk over a table does not pay for the big columns it leaves out", async () => {
  const { db, one } = await servers([]);
  const index = { tree_json: "x".repeat(1_900_000), dep_json: "{}", docs_json: "{}" };
  await one.write([{ op: "insert", table: "projects", row: { id: "p1", name: "Bench", setup_guide: "Read me", ...index } }]);
  assert.equal(await costs(db, () => one.readAfter("projects", null, 9)), 1 + 3 + 1 + 1, "the row, and each part of its index");
  let rows: Row[] = [];
  assert.equal(await costs(db, async () => { rows = await one.readAfter("projects", null, 9, { omit: Object.keys(index) }); }), 1);
  assert.deepEqual(rows, [{ id: "p1", name: "Bench", setup_guide: "Read me" }]);
});

/** Small, seeded and good enough: the same seed gives the same run. */
function dice(seed: number) {
  let s = seed + 0x6d2b79f5;
  return (n: number) => { s = Math.imul(s ^ (s >>> 15), s | 1); s ^= s + Math.imul(s ^ (s >>> 7), s | 61); return ((s ^ (s >>> 14)) >>> 0) % n; };
}

const LANES = ["a", "b", "c", "d"];

/**
 * One random run: three servers, several people writing and reading at once. Each query and each commit
 * waits, and the next one to go on is drawn by lot, with seconds passing in between. One query in twelve fails.
 * Returns what was wrong, or null.
 */
async function run(seed: number): Promise<string | null> {
  const roll = dice(seed), db = standInForFirestore();
  const past = new Map<string, Array<{ at: number; row: Row | null }>>();
  db.onChange = (path, data, at) => {
    const id = /^phd_cards\/([^/]+)$/.exec(path)?.[1];
    if (id) past.set(id, [...(past.get(id) ?? [{ at: 0, row: null }]), { at, row: data }]);
  };
  const drivers = [new FirestoreRows(), new FirestoreRows(), new FirestoreRows()];
  const any = <T>(of: readonly T[]): T => of[roll(of.length)];
  let made = 0, problem: string | null = null;
  const live = () => [...db.docs.keys()].filter((k) => k.startsWith("phd_cards/")).map((k) => k.slice(10));

  await drivers[0].write(Array.from({ length: 12 }, () => insert(card(`c${made++}`, any(LANES)))));

  const waiting: Array<{ go: () => void; what: string; since: number }> = [];
  db.pause = (what) => new Promise((go, fail) => {
    waiting.push({ go: () => (what === "query" && roll(12) === 0 ? fail(Object.assign(new Error("connection reset"), { code: 14 })) : go()), what, since: db.clock });
  });

  const write = async (d: FirestoreRows) => {
    const id = live().length ? any(live()) : null, kind = roll(8);
    const title = `t${made++}`;
    try {
      if (kind < 2 || !id) await d.write([insert(card(`c${made++}`, any(LANES), title))]);
      else if (kind === 2) await d.write([{ op: "delete", table: "cards", id }]);
      else if (kind === 3) { // restored from the bin with its old values
        const row = past.get(id)!.findLast((v) => v.row)!.row!;
        await d.write([{ op: "delete", table: "cards", id }]);
        await d.write([insert({ id, column_id: row.column_id, title: row.title, position: row.position, body: row.body })]);
      } else if (kind === 4) await d.write(live().slice(0, 6).map((k, i) => ({ op: "update", table: "cards", id: k, patch: { position: i + made } }))); // a lane numbered afresh
      else await d.write([{ op: "update", table: "cards", id, patch: kind === 5 ? { title } : { column_id: any(LANES), position: made } }]);
    } catch { /* someone deleted it first */ }
  };
  const read = async (d: FirestoreRows) => {
    const lanes = LANES.filter(() => roll(3) > 0), from = db.clock;
    const rows = await list(d, ...lanes).catch(() => null);
    if (!rows) return; // the ordinary query after it failed too
    const got = new Map(rows.map((r) => [r.id as string, r]));
    const to = db.clock;
    for (const [id, versions] of past) {
      // What this card was at any moment between the question and the answer.
      const possible = versions.filter((v, i) => v.at <= to && (versions[i + 1]?.at ?? Infinity) >= from).map((v) => (v.row && lanes.includes(v.row.column_id as string) ? `${v.row.column_id} ${v.row.title} ${v.row.position}` : "absent"));
      const r = got.get(id), seen = r ? `${r.column_id} ${r.title} ${r.position}` : "absent";
      if (!possible.includes(seen)) problem ??= `seed ${seed}: card ${id} is "${seen}", was ${JSON.stringify([...new Set(possible)])}`;
    }
  };
  const person = async () => { for (let i = 0; i < 9 && !problem; i++) await (roll(5) < 2 ? write : read)(any(drivers)); };

  let open = 5;
  for (let i = 0; i < 5; i++) void person().finally(() => { open--; });
  while (open) {
    await new Promise(setImmediate);
    if (!waiting.length) continue;
    // Firestore's client gives up on a commit after a minute. Here some take a hundred seconds.
    const late = waiting.findIndex((w) => w.what === "commit" && db.clock - w.since > 75e6);
    waiting.splice(late >= 0 ? late : roll(waiting.length), 1)[0].go();
    if (roll(4) === 0) db.pass(roll(25_000));
  }
  return problem;
}

test("every answer is one that was true between the question and the answer, on every server", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (let seed = 1; seed <= 400; seed++) assert.equal(await run(seed), null);
});
