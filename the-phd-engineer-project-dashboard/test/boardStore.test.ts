import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { boardStore } from "../src/components/board/boardStore";
import { laneCards, withMoves, type BoardData, type Move } from "../src/components/board/model";
import { listen } from "../src/lib/liveConnection";
import type { useBoard } from "../src/components/board/useBoard";
import type { CardInfo } from "../src/lib/store/types";

/*
  What the board shows while moves and answers cross each other (#card1371). The server is a stand-in that answers when
  the test says so, in any order: that is what a slow line and a quick hand do.
*/
interface Request { line: string; body: { toColumnId?: string; toPosition?: number | "end" } | null; keepalive?: boolean; answer(status: number, data?: unknown): Promise<void>; drop(): Promise<void>; giveUp(): Promise<void> }
let sent: Request[] = [];
const settle = () => new Promise<void>((r) => { setImmediate(r); });
/** Longer than the board waits for more events before it asks. */
const wait = () => new Promise<void>((r) => { setTimeout(r, 200); });
globalThis.fetch = ((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
  sent.push({
    line: `${init?.method ?? "GET"} ${url}`, body: init?.body ? JSON.parse(String(init.body)) : null, keepalive: init?.keepalive,
    answer: (status, data = {}) => { resolve(new Response(JSON.stringify(data), { status })); return settle(); },
    drop: () => { reject(new TypeError("Failed to fetch")); return settle(); },
    giveUp: () => { reject(new DOMException("signal timed out", "TimeoutError")); return settle(); },
  });
})) as typeof fetch;
/** React asks for the document of the page and for its frames, and the stream of live updates for whether it is seen. */
const page = Object.assign(new EventTarget(), { document: {}, HTMLIFrameElement: class {} });
const looks: string[] = [];
Object.assign(globalThis, { window: page, document: Object.assign(new EventTarget(), { hidden: false }), EventSource: class extends EventTarget { constructor(url: string) { super(); looks.push(url); } close() {} } });
const lines = () => sent.map((r) => r.line.replace("/api/", "").replace("?list=1", ""));
const last = () => sent[sent.length - 1];

const card = (id: string, columnId: string, position: number): CardInfo => ({
  id, ref: id, columnId, appRef: null, title: id, tags: [], priority: null, kind: "task", position, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
});
const start: BoardData = {
  id: "b", projectId: "p", title: "Board", createdAt: "", updatedAt: "",
  columns: ["todo", "work", "test"].map((id, position) => ({ id, boardId: "b", title: id, position, color: null, kind: null })),
  cards: ["a1", "a2", "a3"].map((id, i) => card(id, "todo", i)),
};
const to = (cardId: string, laneId: string, at: Move["at"] = "end"): Move => ({ cardId, laneId, at });
const lanes = (b: BoardData) => b.columns.map((c) => laneCards(b, c.id).map((k) => k.id).join(" ")).join(" | ");

/** A store that somebody looks at, and everything it showed. */
function open(read = true) {
  sent = [];
  const store = boardStore(start), seen: string[] = [];
  const leave = read ? store.subscribe(() => { const now = lanes(store.state().board); if (now !== seen.at(-1)) seen.push(now); }) : () => {};
  return { store, seen, leave, now: () => lanes(store.state().board) };
}

test("a board that reached nobody has the server looked for, and one that was refused has not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store } = open(), leave = listen(() => {}, false);
  void store.reload();
  await last().answer(500);
  t.mock.timers.tick(60_000);
  assert.deepEqual([store.state().failed, looks], [true, []]);
  void store.reload();
  await last().drop();
  t.mock.timers.tick(1000);
  assert.deepEqual([store.state().failed, looks], [true, ["/api/live"]]);
  leave();
});

test("two quick moves: the answer to the first does not take the second back, and the board is asked for once", async () => {
  const { store, seen, now } = open();
  void store.move(to("a1", "work"));
  void store.move(to("a2", "test"));
  assert.equal(now(), "a3 | a1 | a2", "shown at once");
  await sent[0].answer(200);
  assert.deepEqual(lines(), ["PATCH cards/a1", "PATCH cards/a2"], "an answer could not know of the second move: the board is not asked for yet");
  await sent[1].answer(200);
  assert.deepEqual(lines().slice(2), ["GET boards/b"]);
  await last().answer(200, withMoves(start, [to("a1", "work"), to("a2", "test")]));
  assert.deepEqual(seen, ["a2 a3 | a1 | ", "a3 | a1 | a2"], "no card went back at any moment");
  assert.equal(sent.length, 3);
});

test("an answer that was asked for before a move does not undo it", async () => {
  const { store, seen, now } = open();
  void store.reload();
  void store.move(to("a1", "work"));
  await sent[0].answer(200, { ...start, cards: [...start.cards, card("new", "test", 0)] });
  assert.equal(now(), "a2 a3 | a1 | new", "what is new in the answer is shown, and the move stays on top of it");
  await sent[1].answer(200);
  await last().answer(200, withMoves(start, [to("a1", "test")]));
  assert.equal(now(), "a2 a3 |  | a1", "asked for after the move was saved, the answer counts: somebody else moved the card on");
  assert.deepEqual(seen, ["a1 a2 a3 |  | ", "a2 a3 | a1 | ", "a2 a3 | a1 | new", "a2 a3 |  | a1"]);
});

test("a refused move takes back its own card, and no other", async () => {
  const { store, now } = open();
  const first = store.move(to("a1", "work")), second = store.move(to("a2", "test"));
  await sent[0].answer(500);
  assert.equal((await first).ok, false);
  assert.equal(now(), "a1 a3 |  | a2");
  await sent[1].drop();
  assert.equal((await second).status, 0);
  assert.equal(now(), "a1 a2 a3 |  | ");
  await last().drop();
  assert.equal(now(), "a1 a2 a3 |  | ", "with no connection there is no answer, and the card is back all the same");
  assert.deepEqual([store.state().failed, store.state().loading], [true, false]);
});

test("the server gets the moves in the order they were made, each when the one before is answered", async () => {
  const { store, seen, now } = open();
  void store.move(to("a1", "work"));
  void store.move(to("a2", "work", 1));
  void store.move(to("a1", "test"));
  assert.equal(now(), "a3 | a2 | a1");
  assert.deepEqual(lines(), ["PATCH cards/a1"], "a2 went under a1. Without a1 there, the server puts it one place too low");
  await sent[0].answer(500);
  assert.deepEqual(last().body, { toColumnId: "work", toPosition: 1 });
  await sent[1].answer(200);
  assert.deepEqual([last().line, last().body?.toColumnId], ["PATCH /api/cards/a1", "test"], "overtaken on the way, the first move of a1 would win on the server");
  assert.equal(now(), "a3 | a2 | a1", "the first was refused, the last counts");
  await sent[2].answer(200);
  assert.deepEqual(lines(), ["PATCH cards/a1", "PATCH cards/a2", "PATCH cards/a1", "GET boards/b"]);
  assert.equal(seen.filter((s) => s.startsWith("a1")).length, 0);
  void store.move(to("a3", "work"));
  assert.equal(lines().at(-1), "PATCH cards/a3", "with none before it, a move is sent at once");
  await last().answer(200); // left open, it would hold up the moves of the next test: the board is the same
});

test("the same board on the next page: its moves come after those that still wait on the page before, and it asks when they are saved", async () => {
  const { store, leave } = open();
  void store.move(to("a1", "work")); void store.move(to("a2", "work", 1));
  leave();
  const next = boardStore(start), away = next.subscribe(() => {});
  assert.equal(lanes(next.state().board), "a1 a2 a3 |  | ", "opened by a link, it came without them");
  void next.move(to("a2", "test"));
  assert.deepEqual(lines(), ["PATCH cards/a1"], "sent at once, the older move of a2 would be the last one the server hears");
  for (const i of [0, 1, 2]) await sent[i].answer(200);
  assert.deepEqual(lines(), ["PATCH cards/a1", "PATCH cards/a2", "PATCH cards/a2", "GET boards/b"]);
  assert.equal(sent[2].body?.toColumnId, "test");
  away();
  void store.move(to("a3", "work"));
  const third = boardStore(start), gone = third.subscribe(() => {});
  await wait();
  await last().answer(200);
  await wait();
  assert.deepEqual(lines().slice(4), ["PATCH cards/a3", "GET boards/b"], "with no move of its own it asks once, when the last one is saved");
  void third.move(to("a3", "test"));
  gone();
  next.subscribe(() => {});
  await wait();
  assert.equal(lines().at(-1), "PATCH cards/a3", "the browser's Back to the page before: asked now, the answer would not hold that move");
  await last().answer(200);
  await wait();
  assert.equal(lines().at(-1), "GET boards/b");
});

test("a move that is saved after its board was left is told to the page that is open now, once (#card1655)", async () => {
  const heard: string[] = [], home = listen((ev) => { heard.push(`${ev.area} ${ev.projectId} ${ev.action}`); }, false);
  const { store, leave } = open();
  void store.move(to("a1", "work")); void store.move(to("a2", "work"));
  leave();
  await sent[0].answer(200);
  assert.deepEqual(heard, [], "one more is on its way");
  await sent[1].answer(404);
  assert.deepEqual(heard, ["cards p update"], "the second was refused, and the first is saved");
  // The count on Home was read by the server before the move was saved, and the page came on the screen after it.
  const second = open(), go = second.store.move(to("a3", "work"));
  window.dispatchEvent(new Event("phd-page-start"));
  await sent[0].answer(200); await go;
  assert.equal(heard.length, 1, "the board is on the screen still, and asks for itself");
  second.leave();
  await wait();
  assert.equal(heard.length, 2);
  const third = open(), quiet = third.store.move(to("a3", "test"));
  await sent[0].answer(200); await quiet;
  window.dispatchEvent(new Event("phd-page-start"));
  third.leave();
  await wait();
  assert.equal(heard.length, 2, "saved before the next page was asked for: that one knows it, and a read costs money");
  home();
});

test("the page that is open now reads again only for a move it cannot know, and never into a dead line (#card1655)", async (t) => {
  const heard: string[] = [], home = listen((ev) => { heard.push(ev.action); }, false);
  const go = () => window.dispatchEvent(new Event("phd-page-start"));
  const { store, leave } = open();
  void store.move(to("a1", "work"));
  await sent[0].answer(200);
  void store.move(to("a2", "work"));
  go(); leave();
  await last().answer(404);
  assert.deepEqual(heard, [], "the first was saved before that page was asked for, and the second is not saved");
  const back = store.subscribe(() => {});
  void store.move(to("a2", "test"));
  go(); back();
  await last().answer(404);
  assert.deepEqual(heard, [], "what an earlier visit saved is no news either");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  looks.length = 0;
  const again = store.subscribe(() => {});
  void store.move(to("a1", "test")); void store.move(to("a3", "work"));
  const [first] = sent.slice(-1);
  go(); again();
  await first.answer(200);
  await last().drop();
  assert.deepEqual([heard, looks], [[], []], "nobody is there: Next would load the whole page, and the browser shows its error page in its place");
  t.mock.timers.tick(60_000);
  assert.deepEqual(looks, ["/api/live"], "the server is looked for, and the page reads again when it answers");
  home();
});

test("moves behind one that reached nobody do not wait half a minute each (#card1655)", async (t) => {
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => { limits.push(ms); return new AbortController().signal; });
  const { store } = open();
  void store.move(to("a1", "work")); void store.move(to("a2", "work")); void store.move(to("a3", "work")); void store.move(to("a3", "test"));
  await sent[0].giveUp();
  await sent[1].giveUp();
  await sent[2].answer(200);
  await sent[3].answer(200);
  assert.deepEqual(limits.slice(0, 4), [30_000, 10_000, 10_000, 30_000], "a server that was asleep has had its time to start");
  await last().answer(200, start);
  limits.length = 0; sent = [];
  void store.move(to("a1", "test")); void store.move(to("a2", "test"));
  await sent[0].drop();
  await sent[1].answer(200);
  assert.deepEqual(limits.slice(0, 2), [30_000, 30_000], "the line broke off at once, so the server may be asleep still: given up after 10 seconds, the card went back although it was moved");
});

test("a page that is closed sends the moves that still wait, each once", async () => {
  const { store } = open();
  void store.move(to("a1", "work")); void store.move(to("a2", "work", 1)); void store.move(to("a3", "test")); void store.move(to("a3", "work"));
  await sent[0].drop();
  assert.deepEqual(lines(), ["PATCH cards/a1", "PATCH cards/a2"], "loaded again, the browser ends the request on its way first. That says nothing about the next one");
  page.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(lines().slice(2), ["PATCH cards/a3", "PATCH cards/a3"]);
  assert.ok(sent.every((r) => r.keepalive), "without it the browser drops them together with the page");
  for (const r of sent.slice(1)) await r.answer(200);
  page.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(lines().slice(4), ["GET boards/b"], "the browser can show the page again: nothing is sent twice");
});

test("while a card is in the hand the board stands still, and what came meanwhile is shown after the drop", async () => {
  const { store, now } = open();
  void store.reload();
  store.hold();
  await sent[0].answer(200, withMoves(start, [to("a3", "test")]));
  assert.equal(now(), "a1 a2 a3 |  | ");
  void store.reload();
  assert.equal(sent.length, 1, "nothing is asked during a drag");
  void store.move(to("a1", "work"));
  store.release();
  assert.equal(now(), "a2 | a1 | a3");
  await wait();
  assert.deepEqual(lines(), ["GET boards/b", "PATCH cards/a1"], "the move will ask when it is saved");
  await last().answer(200);
  assert.equal(lines().filter((l) => l === "GET boards/b").length, 2);
});

test("only the newest question counts, and a page that was left asks for nothing", async () => {
  const { store, leave, now } = open();
  void store.reload(); void store.reload();
  await sent[1].answer(200, withMoves(start, [to("a1", "test")]));
  await sent[0].answer(200, start);
  assert.equal(now(), "a2 a3 |  | a1");
  leave();
  void store.move(to("a2", "work", 0));
  assert.deepEqual(last().body, { toColumnId: "work", toPosition: 0 });
  await last().answer(200);
  assert.equal(sent.length, 3, "saved, and nobody looks");
  assert.equal(now(), "a3 | a2 | a1", "it is known when the person comes back");
});

test("after the browser's Back the board shows the moves made on the first visit, and asks once what has changed since", async () => {
  const { store, leave, now } = open();
  await wait();
  assert.equal(sent.length, 0, "the page came with its board: a first visit asks for nothing");
  void store.move(to("a1", "work"));
  leave();
  await sent[0].answer(200);
  assert.equal(sent.length, 1);
  store.subscribe(() => {});
  assert.equal(now(), "a2 a3 | a1 | ", "at once, before any answer");
  await wait();
  assert.deepEqual(lines(), ["PATCH cards/a1", "GET boards/b"]);
  await last().answer(200, withMoves(start, [to("a1", "test"), to("a2", "work")]));
  assert.equal(now(), "a3 | a2 | a1");
  await wait();
  assert.equal(sent.length, 2, "once");
});

test("back on the board while its own move still waits: it asks once, when the move is saved", async () => {
  const { store, leave, now } = open();
  void store.move(to("a1", "work"));
  leave();
  store.subscribe(() => {});
  await wait();
  assert.deepEqual([now(), lines()], ["a2 a3 | a1 | ", ["PATCH cards/a1"]]);
  await last().answer(200);
  await wait();
  assert.deepEqual(lines(), ["PATCH cards/a1", "GET boards/b"]);
});

/** The hook as a page uses it, with the real React. A page that draws nothing needs hardly any DOM. */
const visit = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { flushSync } from "react-dom";
        import { createRoot } from "react-dom/client";
        import { useBoard } from "@/components/board/useBoard";
        export function visit(answer) {
          let state;
          const Page = ({ initial }) => { state = useBoard(initial); return null; };
          const root = createRoot({ nodeType: 1, ownerDocument: null, addEventListener() {} });
          const draw = (initial) => flushSync(() => root.render(createElement(Page, { initial })));
          draw(answer);
          return { state: () => state, readsItselfAgain: draw, leave: () => flushSync(() => root.unmount()) };
        }`,
      resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx", sourcefile: "visit.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-visit-"));
  try {
    writeFileSync(path.join(dir, "visit.cjs"), out.outputFiles[0].text);
    return (createRequire(import.meta.url)(path.join(dir, "visit.cjs")) as { visit(answer: BoardData): { state(): ReturnType<typeof useBoard>; readsItselfAgain(answer: BoardData): void; leave(): void } }).visit;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

test("the browser's Back finds the board of that visit by the last answer its page got", async () => {
  sent = [];
  const newer = { ...start }, now = () => lanes(page1.state().board);
  let page1 = visit(start);
  page1.readsItselfAgain(newer);
  void page1.state().move(to("a1", "work"));
  await sent[0].answer(200);
  await last().answer(200, withMoves(start, [to("a1", "work")]));
  page1.leave();
  for (const [answer, which] of [[start, "the first answer"], [newer, "the one after the page had read itself again: the card stood in its old lane, and nothing was asked"]] as const) {
    const before = sent.length;
    page1 = visit(answer);
    assert.equal(now(), "a2 a3 | a1 | ", which);
    await wait();
    assert.equal(sent.length, before + 1, "and it asks once for what is new");
    await last().answer(200, withMoves(start, [to("a1", "work")]));
    page1.leave();
  }
  const before = sent.length;
  page1 = visit({ ...start });
  await wait();
  assert.deepEqual([now(), sent.length - before], ["a1 a2 a3 |  | ", 0], "a page opened by a link shows what it came with, and asks for nothing");
  page1.leave();
});
