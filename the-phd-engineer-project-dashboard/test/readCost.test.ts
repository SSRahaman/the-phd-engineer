import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  What the things people and Claude do all day cost in database reads (#card1354).

  >>> WHY a test: Firestore bills each row a query returns, and nothing looks wrong when a request
  reads 4,000 of them to find the id of one lane. It shows on the bill weeks later. The project here
  has 400 finished cards and 300 pages, so a second list, or a list where none is needed, fails.
*/
delete process.env.PHD_TEST_DB_BACKEND; // the reads are counted on the memory driver (readMeter.ts), also in `npm run test:sqlite`
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const dir = mkdtempSync(path.join(tmpdir(), "phd-read-cost-"));   // Files also lists what lies in the folder of a local dashboard
process.env.PHD_DATA_DIR = dir;
// The daily clean-up runs beside the first request to Files and would add reads of its own.
(globalThis as unknown as { __phdHousekeptDay?: string }).__phdHousekeptDay = new Date().toISOString().slice(0, 10);
const { readsOf } = await import("./readMeter");
const { getDocStore, getStore, resetStores } = await import("../src/lib/store");
const { buildTools } = await import("../src/app/api/mcp/tools");
const { mintToken } = await import("../src/lib/auth/tokens");
const { currentWork } = await import("../src/lib/boardWork");
const { registerDevice } = await import("../src/lib/devices");
const { localPrincipal } = await import("../src/lib/auth/principal");
const { readShared } = await import("../src/lib/sharing");
const { binEntries } = await import("../src/lib/bin");
const { ATTACHMENTS, SHARES } = await import("../src/lib/store/collections");
const boardRoute = await import("../src/app/api/boards/[id]/route");
const cardRoute = await import("../src/app/api/cards/[id]/route");
const textRoute = await import("../src/app/api/cards/[id]/text/route");
const feedbackRoute = await import("../src/app/api/cards/[id]/feedback/route");
const syncRoute = await import("../src/app/api/projects/[id]/docs/sync/route");
const cheatsheetRoute = await import("../src/app/api/projects/[id]/cheatsheets/route");
const promptRoute = await import("../src/app/api/agent/prompt/route");
const briefRoute = await import("../src/app/api/agent/briefing/route");
const claudeSyncRoute = await import("../src/app/api/claude/sync/route");
const filesRoute = await import("../src/app/api/files/route");
const placesRoute = await import("../src/app/api/files/places/route");
const appApiRoute = await import("../src/app/api/projects/[id]/app-api/route");
const contentsRoute = await import("../src/app/api/projects/[id]/contents/route");

const FINISHED = 400, PAGES = 300, NOTES = 20;
/** 14 KB, as long as a page of a real project is. */
const pageText = (i: number) => `# Page ${i}\n\n`.padEnd(14_000, "Made-up words of a page. ");
const origin = "http://localhost", headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
// With a token, as Claude calls them: some answers hold more for Claude than for a browser.
const { raw } = await mintToken({ kind: "api", name: "claude", userId: null, scopes: ["write"] });
const tools = new Map(buildTools({ origin, headers: { authorization: "Bearer " + raw } }).map((t) => [t.name, t]));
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
  for (let i = 0; i < NOTES; i++) await store.addMemory({ projectId: p.id, content: "Remember " + i, author: "ai" });
  for (let i = 0; i < PAGES; i++) await store.createDoc({ projectId: p.id, kind: "dev", title: "Page " + i, content: pageText(i), syncPath: `dev documentation/p${i}.md` });
  card = (await store.createCard({ columnId: lanes["To do"], title: "Open one", kind: "task" })).ref!;
  waiting = (await store.createCard({ columnId: lanes.UAT, title: "Waiting", kind: "task" })).id;
});
after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

test("Claude moves and adds a card without reading the board", async () => {
  const move = await readsOf(() => tools.get("phd_move_card")!.run({ card: "#" + card, from: "To do", lane: "Working on it", note: "started" }));
  assert.ok(move.total < 60, `a move read ${move.total}: ${JSON.stringify(move.by)}`);
  assert.equal(move.by.project_memory, NOTES, "the brief that comes back is composed once");
  assert.equal(move.writes, 4, "the card, its history, its new lane and the time on the board, and no other card");
  const add = await readsOf(() => tools.get("phd_add_card")!.run({ projectId: project, title: "New", kind: "bug" }));
  assert.ok(add.total < 30, `adding read ${add.total}: ${JSON.stringify(add.by)}`);
});

test("an edit of a finished card and a note on it read no list", async () => {
  const store = await getStore(), c = await store.createCard({ columnId: lanes.Done, title: "Finished before", kind: "task" });
  const edit = await readsOf(() => answered(cardRoute.PATCH(request("PATCH", "/api/cards/x", { title: "Finished again" }), at(c.id))));
  assert.deepEqual([edit.by, edit.writes], [{ cards: 1, board_columns: 1 }, 3], "written: the card, its history and the time on the board");
  const note = await readsOf(() => answered(feedbackRoute.POST(request("POST", "/api/cards/x/feedback", { note: "The total is wrong" }), at(c.id))));
  assert.deepEqual([note.by, note.writes], [{ cards: 1, board_columns: 1, counters: 2 }, 5], "and the counter of notes, twice");
  await store.deleteCard(c.id);
});

test("a move to the top of a full lane does not read it, and one between two cards writes one card", async () => {
  const store = await getStore();
  const c = await store.createCard({ columnId: lanes["To do"], title: "Mover", kind: "task" });
  const top = await readsOf(() => store.moveCard(c.id, lanes.Done, 0, { note: "why" }));
  assert.ok(top.total < 10, JSON.stringify(top.by));
  assert.equal((await store.getBoardInfo(board))!.cards.find((x) => x.columnId === lanes.Done && x.position === 0)?.id, c.id);
  const between = await readsOf(() => store.moveCard(c.id, lanes.Done, 30));
  assert.equal(between.writes, 1);
  const moves = (await store.listCardMoves(c.id)).filter((m) => m.kind === "move");
  assert.deepEqual(moves.map((m) => [m.fromCol, m.toCol, m.note]), [["To do", "Done", "why"]], "a new place in the same lane is no history");
  await store.deleteCard(c.id);
});

test("a lane with no room between two cards is not written whole", async () => {
  // Every card dropped on the same spot halves the gap, and after about 50 there is no number left.
  // Firestore saves 400 rows at a time, so a whole lane of 500 could be cut in two and come out scrambled.
  const store = await getStore(), p = await store.createProject({ name: "Full lane", slug: "full-lane" });
  const [todo, , , , done] = await store.listColumns((await store.listBoards(p.id))[0].id);
  const order: string[] = [];
  for (let i = 0; i < 500; i++) order.push((await store.createCard({ columnId: done.id, title: "Old " + i })).id);
  let most = 0;
  for (let i = 0; i < 160; i++) {
    const c = await store.createCard({ columnId: todo.id, title: "New " + i }), place = i % 40 === 39 ? 499 : 250;
    most = Math.max(most, (await readsOf(() => store.moveCard(c.id, done.id, place))).writes);
    order.splice(place, 0, c.id);
  }
  assert.ok(most > 4 && most <= 135, `the largest move wrote ${most} rows`);
  const now = (await store.getBoardInfo((await store.listBoards(p.id))[0].id))!.cards.filter((c) => c.columnId === done.id);
  assert.deepEqual(now.sort((x, y) => x.position - y.position).map((c) => c.id), order);
  await store.deleteProject(p.id);
});

test("a person accepts a card without reading the finished ones", async () => {
  const cost = await readsOf(() => answered(cardRoute.PATCH(request("PATCH", "/api/cards/x", { toColumnId: lanes.Done, toPosition: "end" }), at(waiting))));
  assert.ok(cost.total < 20, JSON.stringify(cost.by));
  assert.equal(cost.writes, 4);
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

test("the home page still has every card that waits for a person, and one app's work is its own", async () => {
  const store = await getStore(), p = await store.createProject({ name: "Two apps", slug: "two-apps" });
  const [todo, , , uat, done] = await store.listColumns((await store.listBoards(p.id))[0].id);
  for (const [columnId, title, appRef] of [[todo.id, "A", "sales"], [todo.id, "B", "hr"], [uat.id, "Check me", null], [done.id, "Old", null]] as const)
    await store.createCard({ columnId, title, appRef, kind: "task" });
  const work = await currentWork(store, p.id);
  assert.deepEqual(work.boards[0].cards.map((c) => c.title).sort(), ["A", "B", "Check me"]);
  assert.deepEqual(work.open.map((c) => c.title).sort(), ["A", "B"], "a card in UAT waits for a person and is not open work");
  assert.deepEqual((await currentWork(store, p.id, "hr")).open.map((c) => c.title), ["B"]);
  await store.deleteProject(p.id);
});

test("no screen that draws a board reads the descriptions", () => {
  for (const page of ["boards/page.tsx", "boards/[id]/page.tsx", "projects/[id]/page.tsx", "page.tsx"])
    assert.doesNotMatch(readFileSync(path.join(import.meta.dirname, "../src/app", page), "utf8"), /\.getBoard\(|getBoardView\(/, page);
});

test("the board screen gets no descriptions, and opening a card reads that card alone", async () => {
  const store = await getStore();
  await store.updateCard(waiting, { body: "<p>Why it waits</p>", tags: ["auth", "safari"], priority: "high", appRef: "sales_app" });
  const board1 = await answered(boardRoute.GET(request("GET", `/api/boards/${board}?list=1`), at(board)));
  const whole = await answered(boardRoute.GET(request("GET", "/api/boards/" + board), at(board)));
  assert.ok(!JSON.stringify(board1).includes('"body"'));
  const seen = board1.cards.find((c: { id: string }) => c.id === waiting);
  assert.deepEqual([seen.tags, seen.priority, seen.appRef], [["auth", "safari"], "high", "sales_app"], "a panel that saves its tags must know them all");
  assert.deepEqual(board1.cards, whole.cards.map((c: object) => { const card = { ...c } as { body?: string | null }; delete card.body; return card; }), "nothing else is missing");
  assert.equal(whole.cards.find((c: { id: string }) => c.id === waiting).body, "<p>Why it waits</p>", "Claude and an older tab still get it");
  let text;
  const cost = await readsOf(async () => { text = await answered(textRoute.GET(request("GET", "/api/cards/x/text"), at(waiting))); });
  assert.equal(cost.total, 1);
  assert.deepEqual(text, { title: "Waiting", content: "<p>Why it waits</p>", updatedAt: (await store.getCard(waiting))!.updatedAt });
  assert.equal((await textRoute.GET(request("GET", "/api/cards/none/text"), at("none"))).status, 404);
});

test("a save says the description has changed, and nothing is lost", async () => {
  const save = (body: object) => cardRoute.PATCH(request("PATCH", "/api/cards/x", body), at(waiting));
  const { bodyVersion } = await tools.get("phd_get_card")!.run({ card: waiting }) as { bodyVersion: string };
  await tools.get("phd_update_card")!.run({ card: waiting, body: "<p>Claude's text</p>", bodyVersion });
  const late = await save({ body: "<p>Mine</p>", bodyWas: "<p>Why it waits</p>" });
  assert.equal(late.status, 409);
  assert.equal((await answered(textRoute.GET(request("GET", "/api/cards/x/text"), at(waiting)))).content, "<p>Claude's text</p>");
  assert.equal((await save({ body: "<p>Both</p>", bodyWas: "<p>Claude's text</p>" })).status, 200);
  assert.equal((await save({ priority: "high" })).status, 200, "nothing else needs the description");
  // The title and the tags are checked the same way (#card1372).
  await tools.get("phd_update_card")!.run({ card: waiting, title: "Claude's title" });
  assert.equal((await save({ title: "Mine", titleWas: "Waiting" })).status, 409);
  assert.equal((await save({ tags: ["mine"], tagsWas: ["an older tag"] })).status, 409);
  const card = await answered(save({ title: "Waiting", titleWas: "Claude's title", tags: ["auth"], tagsWas: ["auth", "safari"] }));
  assert.deepEqual([card.title, card.tags], ["Waiting", ["auth"]]);
  assert.equal((await save({ title: "Waiting", titleWas: "Claude's title", tags: ["auth", "safari"] })).status, 200, "the same words again are no conflict");
});

test("saving one cheatsheet does not read the others", async () => {
  const store = await getStore();
  for (let i = 0; i < 20; i++) await store.setCheatsheet({ projectId: project, library: "lib" + i, content: "first" });
  const save = await readsOf(() => answered(cheatsheetRoute.POST(request("POST", "/api/x", { library: "lib7", content: "second", was: "first" }), at(project))));
  assert.equal(save.by.project_cheatsheets, 2, "once to compare and once to write");
});

test("a stale save is explained whichever copy of the store's code answers", async () => {
  /* A build holds rows.ts more than once, and the server's one store comes from one of them. The query loads a second copy here. */
  const other = await import(new URL("../src/lib/store/rows.ts?copy", import.meta.url).href) as typeof import("../src/lib/store/rows");
  const { isStaleDoc, StaleDoc } = await import("../src/lib/store/rows");
  assert.equal(new other.StaleDoc() instanceof StaleDoc, false, "two copies, two classes");
  assert.equal(isStaleDoc(new other.StaleDoc()), true);
  assert.equal(isStaleDoc(new Error("something else")), false);
  const store = await getStore();
  store.updateCard = async () => { throw new other.StaleDoc(); };
  try {
    const r = await cardRoute.PATCH(request("PATCH", "/api/cards/x", { body: "<p>Mine</p>", bodyWas: "<p>Old</p>" }), at(waiting));
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /has changed. Keep your text/);
  } finally { Reflect.deleteProperty(store, "updateCard"); }
});

test("only the first prompt of a session looks for notes, until a person leaves one", async () => {
  const prompt = () => answered(promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: project, sessionId: "read-cost-session", prompt: "go on" })));
  const first = await readsOf(prompt);
  assert.ok(first.by.cards < FINISHED + 10, "the cards are read once: " + JSON.stringify(first.by));
  const next = await readsOf(prompt);
  assert.ok(next.total < 15, JSON.stringify(next.by));
  await (await getStore()).addCardFeedback({ cardId: waiting, note: "The total is wrong", by: "you" });
  assert.match((await prompt()).digest, /The total is wrong/);
  assert.match((await prompt()).digest, /The total is wrong/, "once more: the first answer may have been lost");
  assert.doesNotMatch((await prompt()).digest, /The total is wrong/);
  assert.ok((await readsOf(prompt)).total < 15, "and then nothing is looked up again");
});

test("a composed prompt reads the project's skills once and the library's names at most once a minute", async () => {
  const { composePrompt } = await import("../src/lib/promptTemplate");
  const { buildBriefing } = await import("../src/lib/briefing");
  const { SKILLS } = await import("../src/lib/store/collections");
  const { noteUsedSkills } = await import("../src/lib/skills/used");
  const docs = await getDocStore();
  for (let i = 0; i < 30; i++) await docs.set(SKILLS, "lib-" + i, { name: "lib-" + i, title: "Lib " + i, description: "Use when testing.", tags: [], files: 1, bytes: 1, versions: 1, published: { seq: 1 }, deletedAt: null });
  await noteUsedSkills(project, ["lib-7", "not-in-library"], new Date().toISOString());
  const { resetPublishedSkillNames } = await import("../src/lib/skills/service");
  resetPublishedSkillNames();
  const compose = () => composePrompt(project, "Use skill:lib-7 here");
  const first = await readsOf(compose), next = await readsOf(compose);
  assert.ok(first.total - next.total >= 30, `${first.total} then ${next.total}`);
  assert.ok(!Object.keys(next.by).some((k) => k === SKILLS), JSON.stringify(next.by));
  for (const text of [await compose(), (await buildBriefing(project))!.markdown]) {
    assert.equal(text.split("## Load these skills before you start").length, 2, "the block stands there once");
    assert.equal(text.split("- `lib-7`").length, 2, "and names the skill once");
    assert.doesNotMatch(text, /not-in-library|skills that fit this stack/);
  }
  // A part 1 saved while it still held the list for the stack loses that list, and nothing else.
  const { saveTemplate, getTemplate } = await import("../src/lib/promptTemplate");
  await saveTemplate(project, { before: "Mine\n\n**Load the skills that fit this stack** (best practice of each is mandatory)\n- `react`\n- `nextjs`\n\n**Next**\n- `kept`" });
  assert.equal((await getTemplate(project)).before, "Mine\n\n**Next**\n- `kept`");
  await saveTemplate(project, { before: "" });
  const { projectContext } = await import("../src/lib/projectContext");
  assert.match((await projectContext(project, null, { list: true }))!.workPrompt!.skills, /- `lib-7`/);
});

test("the numbers before a project is deleted are counted: no card, note or conversation is read (#card1716)", async () => {
  const ask = async (id: string) => {
    let holds: { cards: number; memory: number; pages: number } | null = null;
    const cost = await readsOf(async () => { holds = await answered(contentsRoute.GET(request("GET", `/api/projects/${id}/contents`), at(id))); });
    return { ...cost, holds: holds! };
  };
  const full = await ask(project), empty = await ask((await (await getStore()).createProject({ name: "By mistake", slug: "by-mistake" })).id);
  assert.ok(full.holds.cards > FINISHED && full.holds.memory === NOTES && full.holds.pages === PAGES, JSON.stringify(full.holds));
  // A page and its picture are rows of one table, so the list that the server keeps is looked at when there are any.
  assert.deepEqual([full.by.cards, full.by.project_memory, full.by.project_docs], [1, 1, PAGES + 1], JSON.stringify(full.by));
  // One count for each kind of thing, and one more when a kind is added.
  assert.ok(full.total - PAGES <= 26 && empty.total <= 26, `${full.total} for a full project with ${PAGES} pages, ${empty.total} for an empty one: ${JSON.stringify(empty.by)}`);
});

test("a session start and a sync check read each card and each page once", async () => {
  const start = await readsOf(() => answered(briefRoute.GET(request("GET", "/api/agent/briefing?event=start&project=" + project))));
  assert.ok(start.by.cards < FINISHED + 10, JSON.stringify(start.by));
  const check = await readsOf(() => answered(syncRoute.GET(request("GET", "/api/projects/x/docs/sync?manifest=1&context=new"), at(project))));
  assert.equal(check.by.project_docs, PAGES);
  assert.ok(check.text.project_docs < PAGES * 400, `${check.text.project_docs} characters of pages: a check compares stored fingerprints and loads no text (#card1369)`);
  assert.ok(check.by.cards < FINISHED + 10, JSON.stringify(check.by));
});

test("the snapshot of a bench reads the project, its rules and its connections once, however many apps it has", async () => {
  const { contextSnapshot } = await import("../src/lib/projectContext");
  const { projectFacets } = await import("../src/lib/store/collections");
  const store = await getStore(), docs = await getDocStore();
  const bench = async (slug: string, apps: string[]) => {
    const p = await store.createProject({ name: slug, slug }), far = await store.createProject({ name: slug + " phone", slug: slug + "-phone" });
    const group = await store.createGroup({ name: slug });
    for (const id of [p.id, far.id]) await store.updateProject(id, { groupId: group.id, framework: "frappe" });
    for (let i = 0; i < 30; i++) await store.addMemory({ projectId: p.id, content: "Note " + i, author: "ai" });
    for (let i = 0; i < 9; i++) await store.addSopStep({ projectId: p.id, text: "Step " + i });
    await docs.set(projectFacets(p.id), "frappe", { deviceId: null, deviceName: null, at: "2026-12-01T00:00:00.000Z", apps: apps.map((name) => ({ name, version: null, branch: null, core: false })), sites: [] });
    await contextSnapshot(p.id); // the skills library is read and remembered
    let snap: Awaited<ReturnType<typeof contextSnapshot>> = null;
    const cost = await readsOf(async () => { snap = await contextSnapshot(p.id); });
    assert.deepEqual(snap!.context.apps.map((a: { name: string }) => a.name), apps, "in the order the device sent");
    assert.match(snap!.context.apps[0].prompt.before, /SOP \(9 entries\)[^]*Project memory \(30 notes\)/);
    return cost.by;
  };
  const one = await bench("one-app", ["app_a"]), five = await bench("five-apps", ["app_b", "app_c", "app_d", "app_e", "app_a"]);
  for (const [table, more] of Object.entries({ projects: 0, project_groups: 0, project_group_members: 0, project_memory: 4, project_sop: 4 }))
    assert.equal(five[table] - one[table], more, `${table}: ${one[table]} for one app, ${five[table]} for five`);
});

test("a sync check on the largest project loads no page and no card that has not changed (#card1369)", async () => {
  // On Firestore's rules, where lists are kept between two requests: 1,350 pages of 14 KB and 1,300 cards of 2 KB.
  const { standInForFirestore } = await import("./firestoreStandIn"), { FirestoreRows } = await import("../src/lib/store/firestore/rows"), { RowStore } = await import("../src/lib/store/rowStore");
  const held = (globalThis as unknown as { __phdStores: { data: unknown; dataInit: Promise<unknown> } }).__phdStores, kept = { ...held };
  const cloud = standInForFirestore();
  /** As after a deployment, or an hour without a request: a server that keeps nothing yet. */
  const start = () => { held.data = new RowStore(new FirestoreRows()); held.dataInit = Promise.resolve(held.data); cloud.pass(5 * 60_000); };
  start();
  try {
    const store = await getStore(), p = await store.createProject({ name: "Largest", slug: "largest" });
    await store.saveProjectIndex(p.id, { sizeBytes: 1, fileCount: 1, techStack: [], dirTree: { name: "x".repeat(1_500_000), path: "", size: 1, files: 1, children: [] }, features: [], libraries: [], docs: { files: [], undocumentedDirs: [] }, depGraph: { nodes: [], edges: [], sourceFiles: 0, parsedAt: "" } });
    const [, , , , done] = await store.listColumns((await store.listBoards(p.id))[0].id), rows = new FirestoreRows();
    const many = async (table: string, n: number, row: (i: number) => Record<string, string | number | null>) => { for (let i = 0; i < n; i += 100) await rows.write(Array.from({ length: Math.min(100, n - i) }, (_, k) => ({ op: "insert", table, row: row(i + k) }))); };
    await many("cards", 1300, (i) => ({ id: "c" + i, ref: null, column_id: done.id, app_ref: null, title: "Card " + i, body: "made up ".repeat(250), tags: "[]", priority: null, kind: "task", position: i, created_at: "", updated_at: "" }));
    // As the release before this one stored them: without a fingerprint.
    await many("project_docs", 1350, (i) => ({ id: "d" + i, project_id: p.id, kind: "dev", title: "Page " + i, content: pageText(i), app_ref: null, updated_at: "2026-12-01T00:00:00.000Z", sync_path: `dev documentation/p${i}.md`, source_time: null, image_hash: null }));
    const ask = async (query: string) => {
      const reads = cloud.reads, sent = cloud.sent;
      let answer: { files: unknown[]; contextVersion?: string; context?: unknown } | null = null;
      const other = await readsOf(async () => { answer = await answered(syncRoute.GET(request("GET", "/api/projects/x/docs/sync?manifest=1" + query), at(p.id))); });
      return { ...answer!, reads: cloud.reads - reads + other.total, sent: cloud.sent - sent };
    };
    const first = await ask("&context=new");
    assert.ok(first.sent > 1350 * 14_000, "the first look after the update reads each text, to make its fingerprint");
    start();
    const cold = await ask("&context=" + first.contextVersion);
    assert.equal(cold.context, undefined, "nothing has changed");
    assert.ok(cold.reads < 1350 + 1300 + 100 && cold.sent < 8e6, `a server that just started: ${cold.reads} reads, ${cold.sent} bytes`);
    cloud.pass(60_000);
    const next = await ask("&context=" + first.contextVersion);
    assert.equal(next.context, undefined);
    assert.ok(next.reads < 100 && next.sent < 1.6e6, `a minute later: ${next.reads} reads, ${next.sent} bytes, and nearly all of these are the project's file tree`);
    const pages = await ask("");
    assert.equal(pages.files.length, 1350);
    assert.ok(pages.reads <= 5 && pages.sent < 5_000, `only the pages: ${pages.reads} reads, ${pages.sent} bytes`);
    // What is in it, before somebody deletes it. The first time on a server its list of pages is read, and no text of them.
    const holds = async () => {
      const reads = cloud.reads, sent = cloud.sent;
      let answer: { cards: number; pages: number } | null = null;
      const other = await readsOf(async () => { answer = await answered(contentsRoute.GET(request("GET", `/api/projects/${p.id}/contents`), at(p.id))); });
      assert.deepEqual([answer!.cards, answer!.pages], [1300, 1350]);
      return { reads: cloud.reads - reads + other.total, sent: cloud.sent - sent };
    };
    const again = await holds();
    start();
    const fresh = await holds();
    assert.ok(again.reads <= 31 && again.sent < 10_000, `the list of pages is kept: ${again.reads} reads, ${again.sent} bytes`);
    assert.ok(fresh.reads <= 1350 + 31 && fresh.sent < 1e6, `a server that just started: ${fresh.reads} reads, ${fresh.sent} bytes`);
    // What asks most often needs the project's name, or only to know that it is there. Its file tree is 1.5 MB in two rows (#card1568).
    await registerDevice({ id: "dev-largest", name: "Studio" }, localPrincipal());
    const line = '{"type":"user"}\n';
    let pieces = 0;
    for (const [what, run] of Object.entries({
      "a prompt": () => answered(promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: p.id, sessionId: "largest-session", prompt: "go on" }))),
      "a piece of a conversation": () => answered(claudeSyncRoute.POST(request("POST", "/api/claude/sync", { projectId: p.id, deviceId: "dev-largest", sessionId: "largest-session", offset: line.length * pieces++, chunk: line }))),
      "a call of Claude's": () => tools.get("phd_list_log")!.run({ projectId: p.id }),
      "a project's context for Claude": () => tools.get("phd_project_context")!.run({ projectId: p.id }),
    })) {
      await run(); // the first prompt of a session looks for notes on the cards
      const reads = cloud.reads, sent = cloud.sent;
      await run();
      assert.ok(cloud.sent - sent < 5_000, `${what}: ${cloud.reads - reads} reads, ${cloud.sent - sent} bytes`);
    }
  } finally { Object.assign(held, kept); }
});

/** A project of its own, with some cards and no note from a person, and the hook that runs at each prompt. */
async function quietProject(slug: string) {
  const store = await getStore(), p = await store.createProject({ name: slug, slug });
  const [todo] = await store.listColumns((await store.listBoards(p.id))[0].id);
  for (let i = 0; i < 40; i++) await store.createCard({ columnId: todo.id, title: "Card " + i });
  const prompt = async () => (await answered(promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: p.id, sessionId: `quiet-${slug}-session`, prompt: "go on" })))).digest as string;
  return { prompt };
}

test("a project without a single note is looked through once in a session", async () => {
  const { prompt } = await quietProject("quiet");
  assert.equal((await readsOf(prompt)).by.cards, 40);
  assert.equal((await readsOf(prompt)).by.cards, undefined);
});

test("the page of the Bin reads its entries, and one row for each project that they name (#card1655)", async () => {
  const store = await getStore(), ids: string[] = [];
  for (const name of ["Harbour", "Lighthouse", "Ferry"]) ids.push((await store.createProject({ name, slug: name.toLowerCase() })).id);
  const deletedNote = async (projectId: string) => store.deleteNote((await store.createNote({ projectId, title: "Prices", content: "x" })).id);
  for (const id of ids) for (let i = 0; i < 10; i++) await deletedNote(id);
  await store.deleteProject(ids[2]);
  let shown: Awaited<ReturnType<typeof binEntries>> = [];
  const read = await readsOf(async () => { shown = await binEntries(null); });
  assert.deepEqual([...new Set(shown.filter((e) => ids.includes(e.projectId ?? "")).map((e) => e.project))].sort(), ["Ferry", "Harbour", "Lighthouse"]);
  // The name of a project that is in the Bin is in its own entry.
  const inBin = shown.filter((e) => e.kind === "project").map((e) => e.entityId), others = new Set(shown.map((e) => e.projectId).filter((id) => id && !inBin.includes(id)));
  assert.ok(inBin.includes(ids[2]) && others.has(ids[0]));
  assert.deepEqual(read.by, { trash: shown.length, projects: others.size });
});

test("a guest's open page asks each minute without reading a list of pages", async () => {
  const store = await getStore(), page = (await store.listDocInfo(project))[0];
  const share = async (id: string, type: string, extra = {}) =>
    (await getDocStore()).set(SHARES, id, { type, targetId: project, email: "guest@example.com", audience: "all", app: null, pageId: null, download: false, title: "Bench", createdAt: "", ...extra });
  const ask = async (id: string, more = "") => {
    const cost = await readsOf(async () => { assert.equal((await readShared("guest@example.com", new URLSearchParams(`id=${id}&check=1${more}`))).status, 204); });
    assert.ok(cost.total <= 3 && !cost.by.cards, JSON.stringify(cost.by));
  };
  await share("a".repeat(32), "docs");
  await ask("a".repeat(32));
  await ask("a".repeat(32), "&page=" + page.id);
  await share("b".repeat(32), "docs", { pageId: page.id });
  await ask("b".repeat(32));
  await share("c".repeat(32), "project");
  await ask("c".repeat(32));
  // The list of what is shared looks whether each thing is there: its project or folder, and the page of a link to one page.
  const list = await readsOf(async () => { assert.equal((await (await readShared("guest@example.com", new URLSearchParams())).json()).items.length, 3); });
  assert.deepEqual([list.by.projects, list.by.project_docs, list.by.cards], [3, 1, undefined], JSON.stringify(list.by));
});

test("opening Files reads the names without the texts, and then every row once", async () => {
  const FILES = 60, UNFILED = 5, store = await getStore(), docs = await getDocStore();
  const other = await store.createProject({ name: "Shop", slug: "shop" });
  const projectOf = (i: number) => (i < UNFILED ? null : i % 2 ? project : other.id);
  for (let i = 0; i < FILES; i++) await docs.set(ATTACHMENTS, `read-cost-${i}.png`, { key: `rich/read-cost-${i}.png`, projectId: projectOf(i), name: `Picture ${i}.png`, contentType: "image/png", size: 1, source: "paste", sessionId: null, uploadedBy: "you", createdAt: new Date().toISOString() });
  const list = (more = "") => answered(filesRoute.GET(request("GET", "/api/files?list=1" + more)));
  const places = () => answered(placesRoute.GET(request("GET", "/api/files/places")));
  await places();   // the look for files without a record is done: it runs once an hour

  const names = await readsOf(() => list()), projects = (await store.listProjects()).length;
  assert.ok(names.total <= FILES + projects + 5, JSON.stringify(names.by));
  for (const table of ["cards", "card_moves", "project_docs", "project_log"]) assert.equal(names.by[table], undefined, "the names wait for no text");
  const inProject = Array.from({ length: FILES }, (_, i) => projectOf(i)).filter((p) => p === project).length;
  const tab = await readsOf(() => list("&project=" + project));
  assert.equal(tab.by["x:" + ATTACHMENTS], inProject + UNFILED, "a project's tab reads its own files, and those filed nowhere: one may be used there");

  const search = await readsOf(places), tables = store as unknown as { rawReadAfter(table: string, after: null, limit: number): Promise<unknown[]> };
  for (const [table, n] of Object.entries(search.by)) if (!table.startsWith("x:")) assert.ok(n <= Math.max(1, (await tables.rawReadAfter(table, null, 10_000)).length), `${table} was read more than once: ${n}`);
  assert.equal(search.by["x:" + ATTACHMENTS], undefined, "the page has the files already");
  const whole = await readsOf(() => answered(filesRoute.GET(request("GET", "/api/files"))));
  assert.ok(whole.total <= names.total + search.total, `Claude's answer reads ${whole.total}, the page's two ${names.total} + ${search.total}`);
});

test("a Frappe app and the phone app in front of it cost one read more at a session start, and an unchanged list costs two (#card1670)", async () => {
  const store = await getStore(), group = await store.createGroup({ name: "Shop" });
  const make = async (name: string, more: object) => (await store.updateProject((await store.createProject({ name, slug: name })).id, more))!.id;
  const backend = await make("cost-backend", { framework: "frappe", frappeApp: "shop_api" }), phone = await make("cost-phone", { framework: "flutter" });
  const start = (id: string) => readsOf(() => answered(briefRoute.GET(request("GET", `/api/agent/briefing?event=start&project=${id}`))));
  const list = (n: number) => ({ app: "shop_api", branch: "main", commitAt: null, commits: [], functions: Array.from({ length: n }, (_, i) => ({ name: `shop_api.api.f${i}`, args: [], guest: false, methods: [], about: null, file: "shop_api/api.py", line: i + 1 })), docTypes: [], left: { functions: 0, docTypes: 0 } });
  const send = (n: number) => readsOf(() => answered(appApiRoute.PUT(request("PUT", `/api/projects/${backend}/app-api`, { data: list(n) }), at(backend))));
  await start(phone);
  const alone = await start(phone);
  for (const id of [backend, phone]) await store.updateProject(id, { groupId: group.id });
  await start(phone);
  const connected = await start(phone), facets = "x:projectFacets";
  assert.equal(connected.by[facets], (alone.by[facets] ?? 0) + 1, "what changed lately, in one row");
  await send(300);
  // After most answers of Claude in the app: a file changed, and what the app offers did not.
  const same = await send(300);
  assert.equal(same.total, 2, JSON.stringify(same.by));
  const changed = await send(299);
  assert.ok(changed.total <= 13, `one connected project: ${JSON.stringify(changed.by)}`);
  const page = await readsOf(() => answered(appApiRoute.GET(request("GET", `/api/projects/${backend}/app-api`), at(backend))));
  assert.equal(page.total, 3, "the project, which lists there are, and one of them");
});
