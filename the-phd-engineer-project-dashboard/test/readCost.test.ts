import { after, before, test } from "node:test";
import assert from "node:assert/strict";

/*
  What the things people and Claude do all day cost in database reads (#card1354).

  >>> WHY a test: Firestore bills each row a query returns, and nothing looks wrong when a request
  reads 4,000 of them to find the id of one lane. It shows on the bill weeks later. The project here
  has 400 finished cards and 300 pages, so a second list, or a list where none is needed, fails.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { readsOf } = await import("./readMeter");
const { getStore, resetStores } = await import("../src/lib/store");
const { buildTools } = await import("../src/app/api/mcp/tools");
const { currentWork } = await import("../src/lib/boardWork");
const boardRoute = await import("../src/app/api/boards/[id]/route");
const cardRoute = await import("../src/app/api/cards/[id]/route");
const syncRoute = await import("../src/app/api/projects/[id]/docs/sync/route");
const promptRoute = await import("../src/app/api/agent/prompt/route");
const briefRoute = await import("../src/app/api/agent/briefing/route");

const FINISHED = 400, PAGES = 300;
const origin = "http://localhost", headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const tools = new Map(buildTools({ origin, headers: { "sec-fetch-site": "same-origin" } }).map((t) => [t.name, t]));
const request = (method: string, path: string, body?: unknown) => new Request(origin + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const answered = async (res: Response | Promise<Response>) => { const r = await res; assert.ok(r.ok, `${r.status} ${await r.clone().text()}`); return r.json(); };

let project = "", board = "", lanes: Record<string, string> = {}, card = "", waiting = "";
before(async () => {
  const store = await getStore();
  const p = await store.createProject({ name: "Bench", slug: "bench" });
  project = p.id;
  board = (await store.listBoards(p.id))[0].id;
  lanes = Object.fromEntries((await store.listColumns(board)).map((c) => [c.title, c.id]));
  for (let i = 0; i < FINISHED; i++) {
    const c = await store.createCard({ columnId: lanes["To do"], title: "Finished " + i, kind: "task" });
    await store.moveCard(c.id, lanes.Done, "end", { note: "done" });
  }
  for (let i = 0; i < PAGES; i++) await store.createDoc({ projectId: p.id, kind: "dev", title: "Page " + i, content: "# Page", syncPath: `dev documentation/p${i}.md` });
  card = (await store.createCard({ columnId: lanes["To do"], title: "Open one", kind: "task" })).ref!;
  waiting = (await store.createCard({ columnId: lanes.UAT, title: "Waiting", kind: "task" })).id;
});
after(() => resetStores());

test("Claude moves and adds a card without reading the board", async () => {
  const move = await readsOf(() => tools.get("phd_move_card")!.run({ card: "#" + card, lane: "Working on it", note: "started" }));
  assert.ok(move.total < 60, `a move read ${move.total}: ${JSON.stringify(move.by)}`);
  assert.equal(move.writes, 2, "the card and its history, and no other card");
  const add = await readsOf(() => tools.get("phd_add_card")!.run({ projectId: project, title: "New", kind: "bug" }));
  assert.ok(add.total < 30, `adding read ${add.total}: ${JSON.stringify(add.by)}`);
});

test("a person accepts a card without reading the finished ones", async () => {
  const cost = await readsOf(() => answered(cardRoute.PATCH(request("PATCH", "/api/cards/x", { toColumnId: lanes.Done, toPosition: "end" }), at(waiting))));
  assert.ok(cost.total < 20, JSON.stringify(cost.by));
  assert.equal(cost.writes, 2);
  const done = (await (await getStore()).getBoard(board))!.cards.filter((c) => c.columnId === lanes.Done);
  assert.equal(done.at(-1)?.id, waiting, "it is the last one there");
});

test("a board reads its cards once and no history, and the home page skips the finished ones", async () => {
  const open = await readsOf(() => answered(boardRoute.GET(request("GET", "/api/boards/" + board), at(board))));
  assert.equal(open.by.card_moves, undefined);
  assert.ok(open.by.cards < FINISHED + 10, JSON.stringify(open.by));
  const store = await getStore();
  const home = await readsOf(() => currentWork(store, project));
  assert.ok(home.total < 20, JSON.stringify(home.by));
});

test("only the first prompt of a session looks for notes, until a person leaves one", async () => {
  const prompt = () => answered(promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: project, sessionId: "read-cost-session", prompt: "go on" })));
  const first = await readsOf(prompt);
  assert.ok(first.by.cards < FINISHED + 10, "the cards are read once: " + JSON.stringify(first.by));
  const next = await readsOf(prompt);
  assert.ok(next.total < 15, JSON.stringify(next.by));
  await (await getStore()).addCardFeedback({ cardId: waiting, note: "The total is wrong", by: "you" });
  assert.match((await prompt()).digest, /The total is wrong/);
  assert.doesNotMatch((await prompt()).digest, /The total is wrong/);
});

test("a session start and a sync check read each card and each page once", async () => {
  const start = await readsOf(() => answered(briefRoute.GET(request("GET", "/api/agent/briefing?event=start&project=" + project))));
  assert.ok(start.by.cards < FINISHED + 10, JSON.stringify(start.by));
  const check = await readsOf(() => answered(syncRoute.GET(request("GET", "/api/projects/x/docs/sync?manifest=1&context=new"), at(project))));
  assert.equal(check.by.project_docs, PAGES);
  assert.ok(check.by.cards < FINISHED + 10, JSON.stringify(check.by));
});
