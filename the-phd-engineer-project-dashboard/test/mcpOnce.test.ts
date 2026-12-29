import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { RowDriver } from "../src/lib/store/rows";
import type { AddedKind } from "../src/lib/store/types";
import { BACKENDS, callerWith, dashboard, held, signIn } from "./claudeCalls";

/*
  A call that adds something counts once, however often it arrives (src/lib/mcp/once.ts, #card1408).

  >>> WHY through the real endpoint, and on Firestore's rows as well: on 24 Dec 2026 a lost answer made
  Claude send `phd_add_card` again, and the board had two cards. The two calls can reach two servers,
  so what decides who is first is a write to the database, and each database has its own way.
*/
const { getDocStore } = await import("../src/lib/store");
const { MCP_CALLS } = await import("../src/lib/store/collections");
const { TABLES } = await import("../src/lib/store/rows");
const { COUNTS_ONCE_MS, LOST_MS, WAIT_MS, onceFor } = await import("../src/lib/mcp/once");
const { subscribe } = await import("../src/lib/live");
const { mintToken } = await import("../src/lib/auth/tokens");
const { grantToken, registerClient } = await import("../src/lib/auth/oauthServer");
const { buildTools, MCP_INSTRUCTIONS } = await import("../src/app/api/mcp/tools");

const REPEAT = /^This is the result of the first call, .+ ago\. Nothing was added again\.$/;
const outside = async (f: () => Promise<unknown>) => { const { error } = console; console.error = () => {}; try { return await f(); } finally { console.error = error; } };

/**
 * The clock is the test's own. `until` lets it run while the server works, a tenth of a second at a time, and never faster than 25 times the
 * real one: a real database on a busy computer needs its time.
 */
function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 24) });
  return {
    pass: (ms: number) => t.mock.timers.tick(ms),
    async until<T>(p: Promise<T>): Promise<{ value: T; ms: number }> {
      let done = false, ms = 0;
      void p.finally(() => { done = true; }).catch(() => {});
      for (; ; ms += 100) {
        for (const began = performance.now(); !done && performance.now() - began < 4;) await new Promise((r) => setImmediate(r));
        if (done) return { value: await p, ms };
        assert.ok(ms < 60_000, "no answer after a minute");
        t.mock.timers.tick(100);
      }
    },
  };
}

for (const backend of BACKENDS) {
  test(`${backend}: one card added three times at the same moment is one card, and all three answers name it`, async () => {
    const { project, store, board, cards, claude } = await dashboard(backend);
    const args = { projectId: project.id, title: "Total is off by one cent", kind: "bug", body: "Rounding." };
    const answers = await Promise.all([claude("phd_add_card", args), claude("phd_add_card", args), claude("phd_add_card", args)]);
    assert.deepEqual(await cards(), ["Total is off by one cent"]);
    const [card] = (await store.getBoard(board))!.cards;
    for (const a of answers) assert.deepEqual([a.failed, a.data?.ref, a.data?.id], [false, card.ref, card.id], a.text);
    const said = answers.map((a) => a.said).sort();
    assert.equal(said[0], "", "the first call says nothing more than it did");
    for (const s of said.slice(1)) assert.match(s, REPEAT);
  });

  test(`${backend}: another text, another sign-in and another order of the words`, async () => {
    const { project, cards, claude } = await dashboard(backend), other = await signIn("claude on the laptop");
    const args = { projectId: project.id, title: "Tidy up", body: "One", tags: ["a", "b"] };
    const first = await claude("phd_add_card", args);
    const again = await claude("phd_add_card", { tags: ["a", "b"], body: "One", title: "Tidy up", projectId: project.id });
    assert.deepEqual([again.data.ref, again.text], [first.data.ref, first.text], "the same call, whatever the order of its fields");
    assert.match(again.said, REPEAT);
    for (const [who, more] of [[claude, { body: "Two" }], [claude, { tags: ["b", "a"] }], [other, {}]] as const) {
      const a = await who("phd_add_card", { ...args, ...more });
      assert.deepEqual([a.failed, a.said], [false, ""]);
      assert.notEqual(a.data.ref, first.data.ref);
    }
    assert.equal((await cards()).length, 4);
  });

  // Claude without `phd` gets a new token every hour. It is still the same Claude, sending the same call again.
  test(`${backend}: a call sent again with a renewed token is the same call`, async () => {
    const { project, cards } = await dashboard(backend), args = { projectId: project.id, title: "Round the totals" };
    const reg = await registerClient({ name: "Claude", redirectUris: ["https://claude.example.com/callback"], ip: null });
    assert.ok("client" in reg);
    const consent = (family: string) => ({ name: "Claude", userId: null, scopes: ["write"], clientId: reg.client.id, family });
    const [first, refresh, other] = [await mintToken({ kind: "oauth_access", ...consent("fam_one") }), await mintToken({ kind: "oauth_refresh", ...consent("fam_one") }), await mintToken({ kind: "oauth_access", ...consent("fam_two") })];
    await callerWith(first.raw)("phd_add_card", args);
    const { body } = await grantToken({ grant_type: "refresh_token", refresh_token: refresh.raw, client_id: reg.client.id });
    assert.match((await callerWith((body as Record<string, string>).access_token)("phd_add_card", args)).said, REPEAT);
    assert.deepEqual(await cards(), [args.title]);
    assert.equal((await callerWith(other.raw)("phd_add_card", args)).said, "", "another consent is another sign-in");
  });

  test(`${backend}: after ten minutes the same words are a new wish`, async (t) => {
    const { project, store, claude } = await dashboard(backend), time = clock(t);
    const line = { projectId: project.id, action: "Ran the tests. All pass." };
    const log = async () => (await store.listLog(project.id)).length;
    await claude("phd_log", line);
    time.pass(COUNTS_ONCE_MS - 1000);
    assert.equal((await claude("phd_log", line)).said, "This is the result of the first call, 10 minutes ago. Nothing was added again.");
    assert.equal(await log(), 1);
    time.pass(1000);
    assert.equal((await claude("phd_log", line)).said, "");
    assert.equal(await log(), 2);
    time.pass(12_000);
    assert.equal((await claude("phd_log", line)).said, "This is the result of the first call, 12 seconds ago. Nothing was added again.", "counted from the new one");
  });

  test(`${backend}: a first call that failed frees the way at once`, async () => {
    const { project, store, board, cards, claude } = await dashboard(backend);
    const args = { projectId: project.id, title: "Ship it", lane: "Shipping" };
    const refused = await claude("phd_add_card", args);
    assert.equal(refused.failed, true);
    assert.match(refused.text, /That board has no lane with this title\. Its lanes are: .+\. Nothing was saved\./);
    await store.createColumn({ boardId: board, title: "Shipping" });
    const made = await claude("phd_add_card", args);
    assert.deepEqual([made.failed, made.said, await cards()], [false, "", ["Ship it"]]);
  });

  test(`${backend}: a server that broke does not say that nothing was stored, and the next call is a real attempt`, async () => {
    const { project, store, cards, claude } = await dashboard(backend), args = { projectId: project.id, title: "Once" };
    const createCard = store.createCard;
    store.createCard = async () => { throw new Error("the connection to the database was cut"); };
    const broken = await outside(() => claude("phd_add_card", args)) as Awaited<ReturnType<typeof claude>>;
    store.createCard = createCard;
    assert.equal(broken.failed, true);
    assert.equal(broken.text, "phd_add_card broke off on the server. It may have been carried out or not. Look with phd_search before you send it again.");
    assert.equal((await claude("phd_add_card", args)).said, "");
    assert.deepEqual(await cards(), ["Once"]);
  });

  test(`${backend}: when the first card was deleted meanwhile, the same call adds one`, async () => {
    const { project, store, cards, claude } = await dashboard(backend), args = { projectId: project.id, title: "Again, please" };
    const first = await claude("phd_add_card", args);
    await store.deleteCard(first.data.id);
    const second = await claude("phd_add_card", args);
    assert.equal(second.said, "");
    assert.notEqual(second.data.id, first.data.id);
    assert.deepEqual(await cards(), ["Again, please"]);
    // A memory note that is removed keeps its row, so that it can come back.
    const note = { projectId: project.id, content: "Totals are in cents." };
    const m = await claude("phd_add_memory", note);
    await claude("phd_delete_memory", { id: m.data.id });
    assert.notEqual((await claude("phd_add_memory", note)).data.id, m.data.id);
    assert.equal((await store.listMemory(project.id)).length, 1);
  });

  test(`${backend}: a repeat waits for the first call, and says so when that takes too long`, async (t) => {
    const { project, store, cards, claude } = await dashboard(backend), args = { projectId: project.id, title: "Slow" };
    const time = clock(t), createCard = store.createCard.bind(store);
    let go = () => {}, begin = () => {};
    const gate = new Promise<void>((r) => { go = r; }), begun = new Promise<void>((r) => { begin = r; });
    store.createCard = async (input) => { begin(); await gate; return createCard(input); };
    const first = claude("phd_add_card", args);
    // On a busy computer the second call can overtake the first. Then it is the one that is carried out, and it would be waited for here.
    await time.until(begun);
    const early = await time.until(claude("phd_add_card", args));
    assert.equal(early.value.failed, true);
    assert.ok(early.ms >= WAIT_MS && early.ms < WAIT_MS + 4000, `it waited ${early.ms} ms`);
    assert.match(early.value.text, /^The first phd_add_card call, 2\d seconds ago, is still being carried out\. This one added nothing\. .*phd_search\.$/);
    const waiting = claude("phd_add_card", args);
    go();
    const [a, b] = [await first, (await time.until(waiting)).value];
    assert.deepEqual([a.failed, b.failed, b.data.id], [false, false, a.data.id]);
    assert.match(b.said, REPEAT);
    assert.deepEqual(await cards(), ["Slow"]);
  });

  test(`${backend}: three copies at the same moment, and the first one breaks after it was stored: still one card, and all three say so`, async (t) => {
    const { project, store, cards, claude } = await dashboard(backend), args = { projectId: project.id, title: "Round the totals" };
    const time = clock(t), createCard = store.createCard.bind(store), docs = await getDocStore(), { get } = docs;
    let looks = 0, go = () => {};
    const gate = new Promise<void>((r) => { go = r; });
    docs.get = (async (coll: string, id: string) => { const row = await get.call(docs, coll, id); if (coll === MCP_CALLS) looks++; return row; }) as typeof get;
    store.createCard = async (input) => { await gate; await createCard(input); throw new Error("the connection was cut"); };
    const all = Promise.all([1, 2, 3].map(() => claude("phd_add_card", args)));
    // The first one breaks when the other two have looked at it. The clock stands still until then, so each of them looks once.
    while (looks < 2) await new Promise((r) => setImmediate(r));
    go();
    const { value: answers } = await outside(() => time.until(all)) as { value: Awaited<ReturnType<typeof claude>>[] };
    store.createCard = createCard;
    docs.get = get;
    assert.deepEqual(await cards(), [args.title]);
    for (const a of answers) assert.equal(a.text, "phd_add_card broke off on the server. It may have been carried out or not. Look with phd_search before you send it again.");
    // Claude has been told. The next call is meant, and a real attempt, also within the same millisecond.
    assert.deepEqual([(await claude("phd_add_card", args)).said, (await cards()).length], ["", 2]);
  });

  test(`${backend}: a server that stopped in the middle does not block the call, and Claude is told to look`, async (t) => {
    const { project, store, cards, claude } = await dashboard(backend), args = { projectId: project.id, title: "Cut off" };
    const time = clock(t), createCard = store.createCard.bind(store);
    // It never comes back. Waited for here and not in the store: there the call is known before it gets this far.
    await new Promise<void>((begun) => { store.createCard = () => { begun(); return new Promise(() => {}); }; void claude("phd_add_card", args); });
    store.createCard = createCard;
    time.pass(LOST_MS);
    const told = await claude("phd_add_card", args);
    assert.equal(told.failed, true);
    assert.equal(told.text, "The first phd_add_card call, 2 minutes ago, was never finished: the server that had it has probably stopped. It may have been carried out or not. Look with phd_search. If it is not there, send the same call again, and it will be carried out.");
    const next = await claude("phd_add_card", args);
    assert.deepEqual([next.failed, next.said, await cards()], [false, "", ["Cut off"]]);
  });
}

test("a result that cannot be kept for a repeat is still the answer", async () => {
  const { project, cards, claude } = await dashboard("memory"), docs = await getDocStore(), { patch } = docs;
  docs.patch = async () => { throw new Error("the connection to the database was cut"); };
  const made = await outside(() => claude("phd_add_card", { projectId: project.id, title: "Once" })) as Awaited<ReturnType<typeof claude>>;
  docs.patch = patch;
  assert.deepEqual([made.failed, made.data?.title, await cards()], [false, "Once", ["Once"]]);
});

test("a run that was given up and finishes after all still counts as the first", async (t) => {
  const { project, store, cards, claude } = await dashboard("firestore"), args = { projectId: project.id, title: "Late" };
  const time = clock(t), createCard = store.createCard.bind(store);
  let go = () => {};
  const gate = new Promise<void>((r) => { go = r; });
  store.createCard = async (input) => { await gate; return createCard(input); };
  const first = claude("phd_add_card", args);
  while (!(await (await getDocStore()).query(MCP_CALLS)).length) await new Promise((r) => setImmediate(r));
  time.pass(LOST_MS);
  assert.match((await claude("phd_add_card", args)).text, /was never finished/);
  go();
  const done = await first, again = await claude("phd_add_card", args);
  assert.equal(again.data.id, done.data.id);
  assert.match(again.said, REPEAT);
  assert.deepEqual(await cards(), ["Late"]);
});

test("firestore: a run whose own claim was stored, but never confirmed, does not wait for itself", async (t) => {
  const { db, project, store, claude } = await dashboard("firestore"), time = clock(t);
  // The connection breaks after the write. The client sends it again and reads that somebody was quicker.
  const line = { projectId: project.id, action: "Moved the rounding" };
  const log = async () => {
    let stored = 0;
    db!.loses = (paths) => paths.some((p) => p.includes(MCP_CALLS)) && ++stored === 1;
    const { value } = await time.until(claude("phd_log", line));
    assert.equal(stored, 2, "the claim, whose answer was lost, and the result");
    return [value.failed, value.said];
  };
  assert.deepEqual(await log(), [false, ""], "a new call");
  time.pass(COUNTS_ONCE_MS);
  assert.deepEqual(await log(), [false, ""], "one that takes over from an older one");
  assert.equal((await store.listLog(project.id)).length, 2);
});

test("firestore: the copies reach three servers, and each one asks the database", async () => {
  const { db, project, store, claude } = await dashboard("firestore");
  // Cloud Run runs several servers. Every look at the stores is answered by the next one of three.
  const servers = Array.from({ length: 3 }, () => ({ data: null, dataInit: null, docs: null, objects: null }));
  let turn = 0;
  delete held.__phdStores;
  Object.defineProperty(held, "__phdStores", { configurable: true, get: () => servers[turn++ % 3] });
  db!.pause = (what) => (what === "commit" ? new Promise((r) => setImmediate(r)) : Promise.resolve()); // the writes overlap
  for (let round = 0; round < 10; round++) {
    const args = { projectId: project.id, action: "Round " + round };
    const answers = await Promise.all(Array.from({ length: 6 }, () => claude("phd_log", args)));
    assert.equal(new Set(answers.map((a) => a.data.id)).size, 1, `round ${round}`);
    assert.equal(answers.filter((a) => a.said === "").length, 1);
  }
  delete held.__phdStores;
  assert.equal((await store.listLog(project.id)).length, 10);
});

/* ── every tool that writes ───────────────────────────────────────────────────────────── */

const writers = () => buildTools({ origin: "http://127.0.0.1:4400", headers: {} }).filter((t) => t.scope === "write");

test("every tool that adds counts once: sent three times at once and once more later, it adds one", async () => {
  const { store, project, board, claude } = await dashboard("firestore");
  const other = await store.createProject({ name: "Payments", slug: "payments" });
  const rows = (table: string) => (store as unknown as { rawCount(table: string): Promise<number> }).rawCount(table);
  await store.updateProject(project.id, { framework: "frappe" });
  const card = await store.createCard({ columnId: (await store.listColumns(board))[0].id, title: "Card" });
  const projectId = project.id;
  const ARGS: Record<string, { args: Record<string, unknown>; adds: string }> = {
    phd_create_project: { args: { name: "New one" }, adds: "projects" },
    phd_create_board: { args: { title: "Second", projectId }, adds: "boards" },
    phd_add_card: { args: { projectId, title: "T" }, adds: "cards" },
    phd_card_feedback: { args: { card: card.id, note: "n" }, adds: "card_moves" },
    phd_log: { args: { projectId, action: "a" }, adds: "project_log" },
    phd_add_sop: { args: { projectId, text: "s" }, adds: "project_sop" },
    phd_add_memory: { args: { projectId, content: "c" }, adds: "project_memory" },
    phd_add_roadmap: { args: { projectId, title: "r" }, adds: "project_roadmap" },
    phd_add_doc: { args: { projectId, kind: "dev", title: "d", content: "c" }, adds: "project_docs" },
    phd_add_folder: { args: { projectId, path: "icons/social" }, adds: "project_folders" },
    phd_drive_folder: { args: { name: "Notes" }, adds: "drive_nodes" },
    phd_connect_app: { args: { projectId, app: "sales", connectedId: other.id }, adds: "app_connections" },
  };
  assert.deepEqual(writers().filter((t) => t.adds).map((t) => t.name).sort(), Object.keys(ARGS).sort());
  const { d: driver } = store as unknown as { d: RowDriver }, write = driver.write.bind(driver);
  for (const [name, { args, adds }] of Object.entries(ARGS)) {
    // The database breaks on this write. No tool may call that something it is not, and the next call is a real attempt.
    driver.write = async (ops) => { if (ops.some((o) => o.table === adds)) throw new Error("the connection was cut"); return write(ops); };
    const broken = await outside(() => claude(name, args)) as Awaited<ReturnType<typeof claude>>;
    driver.write = write;
    assert.match(broken.text, new RegExp(`^${name} broke off on the server\\. It may have been carried out or not\\. Look with phd_\\w+ before you send it again\\.$`));
    const before = await rows(adds);
    const answers = [...await Promise.all([1, 2, 3].map(() => claude(name, args))), await claude(name, args)];
    for (const a of answers) assert.deepEqual([a.failed, a.text], [false, answers[0].text], `${name}: ${a.text}`);
    assert.equal(answers.filter((a) => REPEAT.test(a.said)).length, 3, name);
    // A new project brings its own board and its own rules; of the thing itself there is one more.
    assert.equal(await rows(adds) - before, 1, `${name} added more than one row to ${adds}`);
  }
  assert.ok(Object.values(ARGS).every((a) => (TABLES as readonly string[]).includes(a.adds)));
  // What it added is remembered under its id. Without one, a thing deleted meanwhile could not be added again.
  const kept = await (await getDocStore()).query<{ made: { kind: AddedKind; id: string } | null }>(MCP_CALLS);
  assert.equal(kept.length, Object.keys(ARGS).length);
  assert.deepEqual(kept.map((k) => k.made?.kind).sort(), writers().flatMap((t) => (t.adds ? [t.adds.kind] : [])).sort());
  for (const { made } of kept) assert.equal(await store.isThere(made!.kind, made!.id), true, made!.kind);
  assert.equal(await store.isThere("card", "no-such-card"), false);
});

test("Claude is told what to do when no answer comes", () => {
  assert.match(MCP_INSTRUCTIONS, /may have carried it out all the same\. A call that adds something: send exactly the same call again within 10 minutes\. It counts once/);
  assert.equal(COUNTS_ONCE_MS, 10 * 60_000);
});

test("a tool that sets something runs every time, and where to look is a tool that reads", async () => {
  // >>> Changing this list is a decision. A tool that adds, and would add twice, says `adds` in tools.ts.
  assert.deepEqual(writers().filter((t) => !t.adds).map((t) => t.name).sort(), [
    "phd_add_drive_doc",    // the same name is written over
    "phd_add_resource",     // a second one is refused: "has already been added"
    "phd_delete_files", "phd_delete_memory",
    "phd_git_create_pr", "phd_git_merge_pr", // the git host refuses a second one
    "phd_move_card",        // names the lane it starts from
    "phd_publish_skill",    // the same files are no new version
    "phd_revive_memory", "phd_set_cheatsheet", "phd_set_feature_docs", "phd_set_icon", "phd_set_palette", "phd_set_resource_doc", "phd_set_work_prompt", "phd_tag_asset",
    "phd_update_card", "phd_update_project", "phd_update_sop",
  ]);
  const readers = new Set(buildTools({ origin: "http://127.0.0.1:4400", headers: {} }).filter((t) => t.scope === "read").map((t) => t.name));
  for (const t of writers()) if (t.adds) assert.ok(readers.has(t.adds.look), `${t.name}: ${t.adds.look}`);
  // Set A, set B, set A: the third call is the same as the first, and it is meant.
  const { store, project, claude } = await dashboard("memory");
  const files = await Promise.all(["a.png", "b.png"].map((name) => store.upsertAsset({ projectId: project.id, folder: "assets", name, key: name, contentType: "image/png", size: 1 })));
  for (const at of [0, 1, 0]) assert.equal((await claude("phd_set_icon", { projectId: project.id, scope: "module", key: "till", assetId: files[at].id })).failed, false);
  assert.equal((await store.listIconConfig(project.id))[0].assetId, files[0].id);
});

test("the tool Claude is told to look with shows what was added, however large the project is", async () => {
  const { store, project, board, claude } = await dashboard("memory"), projectId = project.id;
  const [todo] = await store.listColumns(board), other = await store.createProject({ name: "Payments", slug: "payments" });
  await store.updateProject(projectId, { framework: "frappe" });
  for (let i = 0; i < 300; i++) {
    const n = String(i).padStart(3, "0");
    await store.createCard({ columnId: todo.id, title: `Card ${n} of the backlog` });
    await store.createDoc({ projectId, kind: "dev", title: `Page ${n}`, content: "Words. ".repeat(60) });
    await store.addMemory({ projectId, content: `Fact ${n}. ` + "Words. ".repeat(40), author: "ai" });
    await store.addRoadmapItem({ projectId, title: `Item ${n}`, detail: "Words. ".repeat(10) });
    await store.addLog({ projectId, actor: "ai", action: `Step ${n}. ` + "Words. ".repeat(80) });
    if (i < 100) await store.addSopStep({ projectId, text: `Rule ${n}. ` + "Words. ".repeat(100) });
    if (i < 100) await store.createProject({ name: `Project ${n}`, slug: `project-${n}` });
    if (i < 100) await store.createFolder({ projectId, path: `icons/${n}` });
    if (i < 100) await store.createDriveFolder({ parentId: null, name: `Folder ${n}` });
  }
  const card = (await store.getBoard(board))!.cards[0].id;
  // What is added, and what Claude knows of it when it looks: the project, or the words themselves.
  const ADD: Record<string, [Record<string, unknown>, Record<string, unknown>?]> = {
    phd_create_project: [{ name: "Zebra" }], phd_create_board: [{ title: "Zebra" }, {}], phd_add_card: [{ projectId, title: "Zebra" }], phd_card_feedback: [{ card, note: "Zebra" }, { card }],
    phd_log: [{ projectId, action: "Zebra" }], phd_add_sop: [{ projectId, text: "Zebra" }], phd_add_memory: [{ projectId, content: "Zebra" }], phd_add_roadmap: [{ projectId, title: "Zebra" }],
    phd_add_doc: [{ projectId, kind: "dev", title: "Zebra", content: "c" }], phd_add_folder: [{ projectId, path: "Zebra" }], phd_drive_folder: [{ name: "Zebra" }, {}], phd_connect_app: [{ projectId, app: "zebra", connectedId: other.id }],
  };
  const hidden: string[] = [], heard: string[] = [], stop = subscribe((ev) => heard.push(ev.area));
  for (const t of writers()) if (t.adds) {
    const [args, look = { projectId }] = ADD[t.name], made = await claude(t.name, args), changed = heard.splice(0);
    // A call that broke tells the readers that a call that worked tells: its thing may be there as well.
    await assert.rejects(onceFor("claude")({ ...t, run: async () => { throw new Error("cut"); } }, args));
    const [area, ...more] = heard.splice(0);
    assert.ok(changed.includes(area) && !more.length, `${t.name}: ${area} is none of ${changed}`);
    const { text } = await claude(t.adds.look, t.adds.look === "phd_search" ? { query: "zebra", projectId } : look);
    if (!text.includes(made.data.ref ?? made.data.feedback?.id ?? made.data.id)) hidden.push(`${t.name}: ${t.adds.look}`);
  }
  stop();
  assert.deepEqual(hidden, []);
});

test("firestore: a card that was stored by a call that broke is found by the search Claude is told to look with, on every server", async (t) => {
  const { db, project, cards, claude } = await dashboard("firestore"), args = { projectId: project.id, title: "Round the totals" };
  const time = clock(t), search = async () => (await time.until(claude("phd_search", { query: args.title }))).value.text;
  // A second server on the same database, with stores, a live feed and a search of its own.
  const here = globalThis as unknown as Record<string, unknown>, second: Record<string, unknown> = {};
  const change = () => { for (const k of ["__phdStores", "__phdLive", "__phdSearch"]) { const v = here[k]; here[k] = second[k]; second[k] = v; } };
  const there = async <T>(f: () => Promise<T>) => { change(); try { return await f(); } finally { change(); } };
  const ofFirst = new Set(db!.live);
  for (const at of [search, () => there(search)]) assert.match(await at(), /^No results/); // what it read is held for two minutes
  for (const look of [...db!.live]) if (!ofFirst.has(look)) { db!.live.delete(look); db!.live.add(() => { change(); try { look(); } finally { change(); } }); }
  let heard = 0;
  change(); subscribe(() => heard++); change();
  time.pass(1); // a server hears what comes after its own start

  db!.loses = (paths) => paths.some((p) => p.includes("_cards/"));
  const broken = await outside(() => claude("phd_add_card", args)) as Awaited<ReturnType<typeof claude>>;
  assert.match(broken.text, /may have been carried out or not\. Look with phd_search before you send it again\.$/);
  assert.deepEqual(await cards(), [args.title], "the write arrived, only its answer did not");
  for (let turn = 0; !heard && turn < 100; turn++) await new Promise((r) => setImmediate(r)); // the news travels through the database
  for (const at of [search, () => there(search)]) assert.match(await at(), /^1 result .*\n\n- #card\d+ card: Round the totals/);
});

test("firestore: after a server that stopped, a slow search says that it could not read the cards, and does not answer from before", async (t) => {
  const { db, store, project, cards, claude } = await dashboard("firestore"), args = { projectId: project.id, title: "Round the totals" };
  const time = clock(t), search = async () => (await time.until(claude("phd_search", { query: args.title }))).value.text;
  assert.match(await search(), /^No results/); // held for two minutes, and used after that when reading takes too long
  // The server that has the call stores the card and stops: no answer, and no word to anybody.
  const { createCard } = Object.getPrototypeOf(store) as typeof store;
  store.createCard = async function (this: typeof store, input) { await createCard.call(this, input); return new Promise(() => {}); };
  void claude("phd_add_card", args);
  while (!(await cards()).length) await new Promise((r) => setImmediate(r));
  time.pass(LOST_MS);
  assert.match((await claude("phd_add_card", args)).text, /was never finished.* Look with phd_search\./);
  db!.pause = (what) => (what === "query" ? new Promise((r) => setTimeout(r, 3000)) : Promise.resolve());
  assert.match(await search(), /could not be read just now and were not searched: .*card/);
  db!.pause = async () => {};
  assert.match(await search(), /^1 result /);
});

test("what is kept for a call says nothing about it in its name, goes away by itself, and costs two writes and a read", async () => {
  const { db, project, claude } = await dashboard("firestore"), args = { projectId: project.id, action: "Moved the rounding" };
  await claude("phd_log", { ...args, action: "something else" }); // the sign-in is known from here on
  let writes: string[] = [];
  db!.onChange = (p) => { writes.push(p); };
  const cost = async () => { writes = []; const before = db!.reads; await claude("phd_log", args); return { reads: db!.reads - before, kept: writes.filter((p) => p.includes(MCP_CALLS)) }; };
  const first = await cost(), again = await cost();
  assert.equal(first.kept.length, 2, "who is first, then the result");
  assert.match(first.kept[0], /^phd_x_mcpCalls\/[0-9a-f]{64}$/);
  assert.deepEqual([again.reads, writes], [2, []], "a repeat reads the result, looks whether the entry is still there, and writes nothing");
  const kept = (await (await getDocStore()).query<{ at: string; expireAt: string }>(MCP_CALLS));
  assert.equal(kept.length, 2);
  for (const k of kept) assert.equal(Date.parse(k.expireAt) - Date.parse(k.at), COUNTS_ONCE_MS);
});
