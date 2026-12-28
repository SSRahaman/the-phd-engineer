import { test } from "node:test";
import assert from "node:assert/strict";
import { RowStore } from "../src/lib/store/rowStore";
import { StaleDoc, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "../src/lib/store/rows";
import { RestoreBlocked } from "../src/lib/store/trashErrors";
import type { DirNode, ProjectIndex } from "../src/lib/store/types";
import { createHash } from "node:crypto";

/*
  The DATA STORE suite — one set of scenarios, run against every row driver.

  >>> WHY one suite for both drivers: the domain logic (`RowStore`) is written once, over a small
  driver seam. The unit tests run on the in-memory driver; production runs on Firestore. If the
  two drivers disagreed about a null filter, an `in` list, an order or a large row, the bug would
  exist only in production. So the SAME scenarios run on both — store.test.ts (memory, always) and
  store.firestore.test.ts (the Firestore emulator, when it is running).

  >>> WHY scenarios and not method-by-method checks: every rule that matters here spans several
  tables — a project owns a board that owns lanes that own cards that own history; the bin holds
  all of it and must put all of it back. A check of one method cannot see a row left behind.

  >>> Not `*.test.ts` on purpose: `npm test` runs every `test/*.test.ts`. A file that only exports
  a suite must not match that glob, or its tests would be registered twice.
*/

export interface StoreHarness {
  name: string;
  /** A brand-new, empty workspace. `driver` is the same one the store sits on. */
  make(): Promise<{ driver: RowDriver; close(): Promise<void> }>;
}

const ISO = "2026-01-05T10:00:00.000Z";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** What a mind-map row looked like while the `flows` table existed. */
const oldFlowRow = (projectId: string | null): Row => ({
  id: "flow_old_1", project_id: projectId, title: "Dependency map", kind: "mindmap",
  scene: JSON.stringify({ nodes: [], edges: [] }), created_at: ISO, updated_at: ISO,
});

/** A directory tree whose JSON is well past Firestore's 1 MiB document limit. */
function bigTree(): DirNode {
  const leaf = (i: number, j: number): DirNode => ({ name: `module_${i}_${j}_${"x".repeat(60)}`, path: `src/pkg_${i}/module_${i}_${j}_${"x".repeat(60)}`, size: 1000 + j, files: 3, children: [] });
  const children = Array.from({ length: 90 }, (_, i) => ({
    name: `pkg_${i}`, path: `src/pkg_${i}`, size: 90_000, files: 270, children: Array.from({ length: 90 }, (_, j) => leaf(i, j)),
  }));
  return { name: "root", path: "", size: 8_100_000, files: 24_300, children };
}

const indexOf = (dirTree: DirNode): ProjectIndex => ({
  sizeBytes: dirTree.size, fileCount: dirTree.files,
  techStack: [{ name: "Rust", url: null, kind: "language" }],
  dirTree,
  features: [{ name: "Importer", tag: "importer", dirs: ["src/importer"] }],
  libraries: [{ name: "serde", version: "1.0.210", kind: "library", url: null, source: "Cargo.toml", dev: false }],
  docs: { files: ["README.md"], undocumentedDirs: ["src/importer"] },
  depGraph: { nodes: [{ feature: "Importer", tag: "importer", files: 4, size: 900 }], edges: [], sourceFiles: 4, parsedAt: ISO },
});

/** `driver`, with somebody else on it who does something right before the next write arrives. */
const beforeWrite = (driver: RowDriver, act: () => Promise<unknown>): RowDriver => {
  let first = true;
  return new Proxy(driver, { get(d, key) {
    if (key === "write") return async (ops: RowOp[]) => { if (first) { first = false; await act(); } return d.write(ops); };
    const value: unknown = Reflect.get(d, key);
    return typeof value === "function" ? value.bind(d) : value;
  } });
};
const deletedBeforeWrite = (driver: RowDriver, table: string, id: string): RowDriver => beforeWrite(driver, () => driver.write([{ op: "delete", table, id }]));

/** `first` and `second` at the same moment on one driver. Their calls are answered in the order of `turns`, what is left after that one by one. */
async function takingTurns(driver: RowDriver, turns: number[], first: (s: RowStore) => Promise<unknown>, second: (s: RowStore) => Promise<unknown>) {
  const calls: Array<Array<() => Promise<void>>> = [[], []], over = [false, false], order: string[] = [];
  let wake = () => {};
  const both = Promise.allSettled([first, second].map((run, who) => run(new RowStore(new Proxy(driver, { get(d, key) {
    const value: unknown = Reflect.get(d, key);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => new Promise((resolve, reject) => {
      calls[who].push(async () => { order.push(`${who} ${String(key)}`); await (value.apply(d, args) as Promise<unknown>).then(resolve, reject); });
      wake();
    });
  } }))).finally(() => { over[who] = true; wake(); })));
  const turn = async (who: number) => {
    while (!calls[who].length && !over[who]) await new Promise<void>((next) => { wake = next; });
    await calls[who].shift()?.();
  };
  for (const who of turns) await turn(who);
  for (let who = 0; !over[0] || !over[1]; who = 1 - who) await turn(who);
  return { answers: await both, order };
}
/** Every order in which `a` calls of one and `b` calls of another can come: 0 for the first, 1 for the second. */
const orders = (a: number, b: number): number[][] =>
  a === 0 ? [Array(b).fill(1)] : b === 0 ? [Array(a).fill(0)] : [...orders(a - 1, b).map((o) => [0, ...o]), ...orders(a, b - 1).map((o) => [1, ...o])];

export function storeSuite(h: StoreHarness): void {
  const t = (name: string, fn: (store: RowStore, driver: RowDriver) => Promise<void>, seed?: (driver: RowDriver) => Promise<void>) =>
    test(`${h.name}: ${name}`, async () => {
      const { driver, close } = await h.make();
      try {
        await driver.init();
        if (seed) await seed(driver);
        const store = new RowStore(driver);
        await store.init();
        await fn(store, driver);
      } finally {
        await close();
      }
    });

  // ── projects ───────────────────────────────────────────────────────────────

  t("a project is created with its board and five lanes, and its name is unique", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    assert.match(p.ref, /^proj\d+$/, "it gets a short #ref");
    assert.equal(p.rootPath, null, "a path is optional — a project can be created from a phone");
    const [board] = await store.listBoards(p.id);
    const full = await store.getBoard(board.id);
    assert.deepEqual(full?.columns.map((c) => c.title), ["To do", "Working on it", "Testing", "UAT", "Done"]);
    assert.equal(full?.columns[3].kind, "uat", "UAT is the lane a person signs off in");
    await assert.rejects(store.createProject({ name: "Atlas", slug: "atlas-2" }), /UNIQUE constraint failed: projects\.name/);
    await assert.rejects(store.createProject({ name: "Other", slug: "atlas" }), /UNIQUE constraint failed: projects\.slug/);
    assert.deepEqual((await store.listProjects()).map((x) => x.name), ["Atlas"], "a refused create leaves nothing behind");
  });

  t("renaming a project keeps names unique and carries the auto-named board along", async (store) => {
    const a = await store.createProject({ name: "Atlas", slug: "atlas" });
    await store.createProject({ name: "Borealis", slug: "borealis" });
    await assert.rejects(store.updateProject(a.id, { name: "Borealis" }), /UNIQUE/);
    const renamed = await store.updateProject(a.id, { name: "Atlas 2", framework: "rust" });
    assert.equal(renamed?.name, "Atlas 2");
    assert.equal(renamed?.framework, "rust");
    assert.equal((await store.listBoards(a.id))[0].title, "Atlas 2 board");
    assert.equal(await store.updateProject("nope", { name: "x" }), null);
  });

  t("an index larger than one document round-trips, and the project LIST leaves it out", async (store) => {
    const p = await store.createProject({ name: "Big", slug: "big" });
    const tree = bigTree();
    assert.ok(JSON.stringify(tree).length > 1_100_000, "the fixture really is past the 1 MiB document limit");
    const saved = await store.saveProjectIndex(p.id, indexOf(tree));
    assert.equal(saved?.fileCount, 24_300);
    const full = await store.getProject(p.id);
    assert.deepEqual(full?.dirTree, tree, "the whole tree comes back, byte for byte");
    assert.equal(full?.depGraph?.sourceFiles, 4);
    assert.deepEqual(full?.docs.files, ["README.md"]);
    const [listed] = await store.listProjects();
    assert.equal(listed.dirTree, null, "a list never carries megabytes of tree per project");
    assert.equal(listed.fileCount, 24_300, "…but it still has the numbers a card shows");
    assert.deepEqual([await store.getProjectInfo(p.id), await store.getProjectInfo("nobody")], [listed, null], "one project, read as the list has it");
    // a second, smaller index replaces the first — no stale parts of the big one may survive
    const small = { name: "root", path: "", size: 10, files: 1, children: [] };
    await store.saveProjectIndex(p.id, indexOf(small));
    assert.deepEqual((await store.getProject(p.id))?.dirTree, small);
  });

  // ── an account for each app of a bench (#card1611) ─────────────────────────

  const SALES = { repoUrl: "https://github.com/demo-work/sales_app", forgeCredentialId: "cred-work" }, SCHOOL = { repoUrl: "https://github.com/demo-school/school_app", forgeCredentialId: "cred-school" };
  /** A bench whose two apps have an account each. */
  const benchWithAccounts = async (store: RowStore) => {
    const p = await store.createProject({ name: "Demo bench", slug: "demo-bench", rootPath: "/bench" });
    assert.deepEqual(p.appAccounts, {});
    await store.setAppAccount(p.id, "sales_app", SALES);
    assert.deepEqual((await store.setAppAccount(p.id, "school_app", SCHOOL))?.appAccounts, { sales_app: SALES, school_app: SCHOOL });
    return p.id;
  };
  const accountsOf = async (store: RowStore, id: string) => (await store.getProject(id))?.appAccounts;

  t("an app's account is saved, changed and taken away, and every reader of the project sees it", async (store) => {
    const id = await benchWithAccounts(store);
    for (const read of [await store.getProject(id), await store.getProjectInfo(id), (await store.listProjects())[0]]) assert.deepEqual(read?.appAccounts, { sales_app: SALES, school_app: SCHOOL });
    await store.setAppAccount(id, "sales_app", SCHOOL);
    await store.setAppAccount(id, "school_app", null);
    assert.deepEqual(await accountsOf(store, id), { sales_app: SCHOOL });
    await store.setAppAccount(id, "nobody", null);
    await store.setAppAccount(id, "sales_app", null);
    assert.deepEqual(await accountsOf(store, id), {});
    assert.equal(await store.setAppAccount("nope", "sales_app", SALES), null);
  });

  t("whatever saves a project leaves the accounts of its apps, also the release before, and the Bin brings them back", async (store, driver) => {
    const id = await benchWithAccounts(store), both = { sales_app: SALES, school_app: SCHOOL };
    await store.updateProject(id, { name: "Demo bench 2", description: "ours", repoUrl: "https://github.com/demo-work/bench", forgeCredentialId: "cred-own" });
    await store.saveProjectIndex(id, indexOf(bigTree()));
    await store.setProjectPalette(id, [{ name: "Brand", color: "#1f6feb" }]);
    assert.deepEqual(await accountsOf(store, id), both);
    // The release before this one names the columns it knows, and no others. It runs beside this one for some minutes.
    await driver.write([{ op: "update", table: "projects", id, patch: { description: "from the older one", tree_json: JSON.stringify({ name: "root", path: "", size: 1, files: 1, children: [] }), updated_at: "2099-01-01T00:00:00.000Z" } }]);
    assert.deepEqual(await accountsOf(store, id), both);
    const project = await store.getProject(id);
    await store.deleteProject(id);
    const [entry] = await store.listTrash();
    await store.restoreTrash(entry.id);
    assert.deepEqual(await store.getProject(id), project, "the same project, field for field");
  });

  t("a project from before this column, and one whose column holds anything else, has no accounts of apps", async (store, driver) => {
    const { id } = await store.createProject({ name: "Atlas", slug: "atlas" });
    const before = { ...(await driver.get("projects", id))! };
    delete before.app_accounts;
    const junk = ["", "no json", "7", "[]", "null", JSON.stringify([SALES]), JSON.stringify({ sales_app: null, "../x": SALES, "": SALES, school_app: { repoUrl: SCHOOL.repoUrl }, one: { repoUrl: 1, forgeCredentialId: 2 } }), `{"__proto__": ${JSON.stringify(SALES)}}`];
    await driver.writeAll("projects", [{ ...before, id: "old" }, ...junk.map((text, i) => ({ ...before, id: `junk${i}`, app_accounts: text }))]);
    for (const p of await store.listProjects()) assert.deepEqual(p.appAccounts, {}, p.id);
    assert.deepEqual((await store.setAppAccount("old", "sales_app", SALES))?.appAccounts, { sales_app: SALES });
  });

  t("two owners who choose in the same moment, for two apps or for one, lose no choice, whoever is first", async (store, driver) => {
    for (const turns of orders(2, 2)) {
      const { id } = await store.createProject({ name: `Bench ${turns.join("")}`, slug: `bench-${turns.join("")}` });
      const { answers, order } = await takingTurns(driver, turns, (s) => s.setAppAccount(id, "sales_app", SALES), (s) => s.setAppAccount(id, "school_app", SCHOOL));
      assert.deepEqual(answers.map((a) => a.status), ["fulfilled", "fulfilled"], order.join(", "));
      assert.deepEqual(await accountsOf(store, id), { sales_app: SALES, school_app: SCHOOL }, order.join(", "));
    }
    const { id } = await store.createProject({ name: "Gone", slug: "gone" });
    assert.equal(await new RowStore(deletedBeforeWrite(driver, "projects", id)).setAppAccount(id, "sales_app", SALES), null, "deleted meanwhile");
  });

  t("a deleted account leaves every project and every app that used it, and no other choice is lost", async (store, driver) => {
    const make = (label: string) => store.createForgeCredential({ label, host: "github", tokenType: "classic", tokenEnc: "sealed", tokenTail: "tail", username: label });
    const [work, school] = [await make("demo-work"), await make("demo-school")], id = await benchWithAccounts(store);
    const other = await store.createProject({ name: "Atlas", slug: "atlas", repoUrl: SALES.repoUrl, forgeCredentialId: work.id });
    const sales = { ...SALES, forgeCredentialId: work.id }, marks = { ...SCHOOL, forgeCredentialId: school.id };
    await store.setAppAccount(id, "sales_app", sales);
    await store.setAppAccount(id, "school_app", null);
    // An owner chooses for the second app right before the deletion is written.
    await new RowStore(beforeWrite(driver, () => store.setAppAccount(id, "school_app", marks))).deleteForgeCredential(work.id);
    assert.deepEqual(await accountsOf(store, id), { school_app: marks });
    assert.equal((await store.getProject(other.id))?.forgeCredentialId, null);
    assert.deepEqual((await store.listForgeCredentials()).map((c) => c.id), [school.id]);
  });

  // ── cards — the only unit of work ──────────────────────────────────────────

  t("a card is tagged task or bug, keeps a history, and resolves by its #ref", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const board = (await store.getBoard((await store.listBoards(p.id))[0].id))!;
    const [todo, doing] = board.columns;

    const bug = await store.createCard({ columnId: todo.id, title: "Login loops forever", kind: "bug", priority: "high", tags: ["auth"], by: "ai" });
    const plain = await store.createCard({ columnId: todo.id, title: "Tidy the README" });
    assert.equal(bug.kind, "bug");
    assert.equal(bug.priority, "high");
    assert.equal(plain.kind, null, "a card with no kind is simply untyped");
    assert.deepEqual([bug.position, plain.position], [0, 1]);
    assert.match(bug.ref ?? "", /^card\d+$/);

    const edited = await store.updateCard(bug.id, { kind: "task", title: "Login loops forever" }, "you");
    assert.equal(edited?.kind, "task");
    await store.updateCard(bug.id, { kind: "task" }, "you");           // same value again → no history row
    await store.moveCard(bug.id, doing.id, 0, { note: "picking this up", by: "ai" });
    await store.addCardFeedback({ cardId: bug.id, note: "still happens on Safari", by: "you" });

    const moves = await store.listCardMoves(bug.id);
    assert.deepEqual(moves.map((m) => m.kind).sort(), ["create", "edit", "feedback", "move"], "one row per real event");
    assert.equal(moves.find((m) => m.kind === "edit")?.note, "Edited kind");
    assert.equal(moves.find((m) => m.kind === "move")?.note, "picking this up");

    const hit = await store.resolveRef(bug.ref!);
    assert.ok(hit && hit.type === "card");
    assert.deepEqual([hit.projectId, hit.boardId, hit.lane], [p.id, board.id, "Working on it"]);
    assert.equal((await store.resolveRef(p.ref))?.type, "project");
    assert.equal(await store.resolveRef("card99999"), null);

    const fb = await store.listHumanFeedback(p.id);
    assert.deepEqual(fb.map((f) => f.note), ["still happens on Safari"], "a person's note on a card reaches the project's feedback list");

    const after = (await store.getBoard(board.id))!;
    assert.deepEqual(after.cards.filter((c) => c.columnId === todo.id).map((c) => [c.title, c.position]), [["Tidy the README", 0]], "the lane it left is re-numbered");
    await assert.rejects(store.createCard({ columnId: "no-such-lane", title: "x" }), /FOREIGN KEY|column/i);
  });

  t("neither are a title and tags", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const lane = (await store.listColumns((await store.listBoards(p.id))[0].id))[0].id;
    const card = await store.createCard({ columnId: lane, title: "Login", tags: ["auth"] });
    await store.updateCard(card.id, { title: "Login on Safari", tags: ["auth", "safari"] }, "ai");
    await assert.rejects(store.updateCard(card.id, { title: "Sign in" }, "you", { title: "Login" }), StaleDoc);
    await assert.rejects(store.updateCard(card.id, { tags: ["login"] }, "you", { tags: ["auth"] }), StaleDoc);
    const kept = (await store.getCard(card.id))!;
    assert.deepEqual([kept.title, kept.tags], ["Login on Safari", ["auth", "safari"]]);
    assert.equal((await store.updateCard(card.id, { title: "Sign in on Safari" }, "you", { title: "Login on Safari" }))!.title, "Sign in on Safari");
    assert.deepEqual((await store.updateCard(card.id, { tags: ["login", "safari"] }, "you", { tags: ["auth", "safari"] }))!.tags, ["login", "safari"]);
    assert.equal((await store.updateCard(card.id, { title: "Sign in on Safari" }, "you", { title: "Login on Safari" }))!.title, "Sign in on Safari", "sent again because the answer was lost");
  });

  t("a description is not replaced by someone who has not seen the latest one", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const lanes = await store.listColumns((await store.listBoards(p.id))[0].id);
    const card = await store.createCard({ columnId: lanes[0].id, title: "Login", body: "first" });
    await store.updateCard(card.id, { body: "Claude's text" }, "ai");
    await assert.rejects(store.updateCard(card.id, { body: "mine" }, "you", { body: "first" }), StaleDoc);
    assert.equal((await store.getCard(card.id))!.body, "Claude's text");
    await store.moveCard(card.id, lanes[1].id, 0); // a move is no other description
    assert.equal((await store.updateCard(card.id, { body: "both" }, "you", { body: "Claude's text" }))!.body, "both");
    assert.equal((await store.updateCard(card.id, { body: "both" }, "you", { body: "Claude's text" }))!.body, "both", "sent again because the answer was lost: it is there already");
    const empty = await store.createCard({ columnId: lanes[0].id, title: "No text yet" });
    assert.equal((await store.updateCard(empty.id, { body: "added" }, "you", { body: "" }))!.body, "added");
    assert.equal((await store.updateCard(card.id, { body: "from a tool" }))!.body, "from a tool");
    const held = (await store.getCard(card.id))!.body!;
    const both = await Promise.allSettled([store.updateCard(card.id, { body: "of Claude" }, "ai", { body: held }), store.updateCard(card.id, { body: "of a person" }, "you", { body: held })]);
    assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"], "two saves that began with the same text: one is refused, none is lost without a word");
  });

  t("an SOP step is not replaced by someone who has not seen the latest text, nor is one that has no time of its own", async (store, driver) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const step = await store.addSopStep({ projectId: p.id, text: "first" });
    // As a release before 27 Dec 2026 wrote it: without `updated_at`.
    await driver.writeAll("project_sop", [{ id: "old-step", project_id: p.id, position: 7, text: "first", dir_ref: null, skill_ref: null, app_ref: null, created_at: ISO }]);
    for (const id of [step.id, "old-step"]) {
      await assert.rejects(store.updateSopStep(id, { text: "mine" }, "another text"), StaleDoc);
      const both = await Promise.allSettled([store.updateSopStep(id, { text: "of Claude" }, "first"), store.updateSopStep(id, { text: "of a person" }, "first")]);
      assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"], "two edits that began with the same text: one is refused");
      const held = (await store.getSopStep(id))!.text;
      assert.equal((await store.updateSopStep(id, { text: "both" }, held))!.text, "both");
      assert.equal((await store.updateSopStep(id, { text: "from the page", dirRef: "src" }))!.dirRef, "src");
    }
    assert.equal(await store.updateSopStep("gone", { text: "x" }, "first"), null);
    assert.equal(await store.getSopStep("gone"), null);
  });

  t("a card is not moved out of a lane it has left", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const [, working, testing, , done] = await store.listColumns((await store.listBoards(p.id))[0].id);
    const card = await store.createCard({ columnId: working.id, title: "Login" });
    const at = async () => (await store.getCard(card.id))!.columnId, moves = async () => (await store.listCardMoves(card.id)).filter((m) => m.kind === "move").length;
    await store.moveCard(card.id, testing.id, 0, { by: "ai", from: working.id });
    await store.moveCard(card.id, done.id, "end", { by: "you" }); // a person drags what they see
    await assert.rejects(store.moveCard(card.id, testing.id, 0, { by: "ai", from: working.id }), StaleDoc);
    assert.deepEqual([await at(), await moves()], [done.id, 2]);
    const both = await Promise.allSettled([working, testing].map((to) => store.moveCard(card.id, to.id, 0, { by: "ai", from: done.id })));
    assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"], "two moves out of one lane: one is refused");
    assert.deepEqual([await at(), await moves()], [both[0].status === "fulfilled" ? working.id : testing.id, 3]);
  });

  t("a card is not moved to another board: its number and its history are of the project it is in", async (store) => {
    const [near, far] = await Promise.all(["Orbit", "Comet"].map(async (name) => store.listColumns((await store.listBoards((await store.createProject({ name, slug: name.toLowerCase() })).id))[0].id)));
    const card = await store.createCard({ columnId: near[0].id, title: "Login" }), now = async () => [await store.getCard(card.id), await store.listCardMoves(card.id)], was = await now();
    for (const to of [0, 3, "end"] as const) await assert.rejects(store.moveCard(card.id, far[1].id, to, { note: "Go on", by: "you" }), /on another board/);
    assert.deepEqual(await now(), was);
  });

  // ── two at the same time ───────────────────────────────────────────────────

  /** Both at once. The quick one starts a little later in each round, so it meets the slow one at every point of its way. */
  async function meanwhile(round: number, slow: () => Promise<unknown>, quick: () => Promise<unknown>) {
    const late = async () => { for (let n = 0; n < round % 8; n++) await new Promise(setImmediate); return quick(); };
    await Promise.all([slow(), late()]);
  }

  t("a text saved while a computer sends its index is there afterwards, 40 times of 40", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), tree = bigTree(), undone: number[] = [];
    for (let i = 0; i < 40; i++) {
      const words = `written by a person in round ${i}`;
      await meanwhile(i, () => store.saveProjectIndex(p.id, { ...indexOf(tree), fileCount: i }), () => store.updateProject(p.id, { description: words, setupGuide: words, aiPhilosophy: words }));
      const [now] = await store.listProjects();
      assert.equal(now.fileCount, i, "the index is stored as well");
      if ([now.description, now.setupGuide, now.aiPhilosophy].some((text) => text !== words)) undone.push(i);
    }
    assert.deepEqual(undone, [], "rounds in which the text was silently undone");
    assert.deepEqual((await store.getProject(p.id))?.dirTree, tree);
  });

  t("a card moved while a very long text is saved stays where it was put, 40 times of 40", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), lanes = await store.listColumns((await store.listBoards(p.id))[0].id);
    const card = await store.createCard({ columnId: lanes[0].id, title: "Long one" }), undone: number[] = [];
    for (let i = 0; i < 40; i++) {
      const body = String.fromCodePoint(0x915 + i).repeat(40_000), to = lanes[(i + 1) % 4].id; // 120 KB, the most a card takes from this script
      await meanwhile(i, () => store.updateCard(card.id, { body }, "ai"), () => store.moveCard(card.id, to, 0, { by: "you" }));
      const now = await store.getCard(card.id);
      if (now?.columnId !== to || now.body !== body) undone.push(i);
    }
    assert.deepEqual(undone, [], "rounds in which the card went back or the text was lost");
    const kinds = (await store.listCardMoves(card.id)).map((m) => m.kind);
    assert.deepEqual([kinds.filter((k) => k === "edit").length, kinds.filter((k) => k === "move").length], [40, 40], "each is in the history once");
  });

  t("a description is saved although the card is moved, renamed or gets a note in the same moment", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), lanes = await store.listColumns((await store.listBoards(p.id))[0].id);
    const { id } = await store.createCard({ columnId: lanes[0].id, title: "Login", body: "text 0" });
    const others = [() => store.moveCard(id, lanes[1].id, "end"), () => store.updateCard(id, { title: "Sign in" }), () => store.addCardFeedback({ cardId: id, note: "Seen" })];
    for (const [i, other] of others.entries()) {
      const saved = await new RowStore(beforeWrite(driver, other)).updateCard(id, { body: `text ${i + 1}` }, "you", { body: `text ${i}` });
      assert.equal(saved?.body, `text ${i + 1}`);
    }
    const now = await store.getCard(id);
    assert.deepEqual([now?.body, now?.columnId, now?.title], ["text 3", lanes[1].id, "Sign in"]);
    assert.equal((await store.listCardMoves(id)).filter((m) => m.kind === "edit").length, 4, "each edit is in the history once");
    // Another text is another text, also in that moment.
    await assert.rejects(new RowStore(beforeWrite(driver, () => store.updateCard(id, { body: "of Claude" }))).updateCard(id, { body: "mine" }, "you", { body: "text 3" }), StaleDoc);
    assert.equal((await store.getCard(id))?.body, "of Claude");
  });

  t("a session's name and its star, set at the same time, are both kept", async (store) => {
    await store.setClaudeSessionName("session-1", "Login");
    await Promise.all([store.setClaudeSessionName("session-1", "Login on Safari"), store.setClaudeSessionStar("session-1", true)]);
    assert.deepEqual((await store.listClaudeSessionMarks()).map((m) => [m.name, m.starred]), [["Login on Safari", true]]);
    await Promise.all([store.setClaudeSessionStar("session-1", false), store.setClaudeSessionName("session-1", "Login again")]);
    assert.deepEqual((await store.listClaudeSessionMarks()).map((m) => [m.name, m.starred]), [["Login again", false]]);
    await store.setClaudeSessionName("session-2", "Prices");
    const of = async (...ids: string[]) => (await store.listClaudeSessionMarks(ids)).map((m) => m.name);
    assert.deepEqual([await of("session-2", "session-9"), await of("session-9"), await of(), (await store.listClaudeSessionMarks()).length], [["Prices"], [], [], 2], "only of the sessions that were asked for");
  });

  t("a session's name and its star, set or cleared in the same moment, are both what was asked for, in every order", async (store, driver) => {
    let n = 0;
    for (const was of [[null, false], ["Login", false], [null, true], ["Login", true]] as const) for (const name of ["Sign in", null]) for (const starred of [true, false]) for (const turns of orders(2, 2)) {
      const sid = `session-${++n}`;
      await store.setClaudeSessionName(sid, was[0]);
      await store.setClaudeSessionStar(sid, was[1]);
      const { answers, order } = await takingTurns(driver, turns, (s) => s.setClaudeSessionName(sid, name), (s) => s.setClaudeSessionStar(sid, starred));
      const told = `${JSON.stringify(was)} to ${JSON.stringify([name, starred])}: ${order.join(", ")}`;
      assert.deepEqual(answers.map((a) => a.status), ["fulfilled", "fulfilled"], told);
      assert.deepEqual((await driver.find("claude_session_names", { session_id: sid })).map((m) => [m.name || null, !!m.starred]), name || starred ? [[name, starred]] : [], told);
    }
  });

  t("a change of something that is deleted in the same moment finds nothing, and nothing of it is stored", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), projectId = p.id;
    const [board] = await store.listBoards(projectId), lanes = await store.listColumns(board.id);
    const idOf = async (made: Promise<{ id: string }>) => (await made).id;
    const card = () => idOf(store.createCard({ columnId: lanes[0].id, title: "x", body: "old" }));
    const newPage = () => store.createDoc({ projectId, kind: "dev", title: "Page", content: "# Page" }), page = await newPage();
    const late: Array<[table: string, id: string, change: (s: RowStore, id: string) => Promise<unknown>]> = [
      ["cards", await card(), (s, id) => s.updateCard(id, { title: "y" }, "you")],
      ["cards", await card(), (s, id) => s.updateCard(id, { body: "new" }, "you", { body: "old" })],
      ["cards", await card(), (s, id) => s.moveCard(id, lanes[1].id, 0, { note: "Go on", by: "you" })],
      ["cards", await card(), (s, id) => s.moveCard(id, lanes[0].id, 1)],
      ["cards", await card(), (s, id) => s.moveCard(id, lanes[0].id, "end", { note: "Here already", by: "you" })],
      ["cards", await card(), (s, id) => s.addCardFeedback({ cardId: id, note: "One more thing" })],
      ["project_docs", page.id, (s, id) => s.updateDoc(id, { content: "new" }, page.updatedAt)],
      ["project_docs", (await newPage()).id, (s, id) => s.updateDoc(id, { content: "new" })],
      ["project_notes", await idOf(store.createNote({ projectId, title: "Note", content: "old" })), (s, id) => s.updateNote(id, { content: "new" })],
      ["project_sop", await idOf(store.addSopStep({ projectId, text: "Read first" })), (s, id) => s.updateSopStep(id, { text: "Read twice" })],
      ["project_roadmap", await idOf(store.addRoadmapItem({ projectId, title: "Search" })), (s, id) => s.setRoadmapStatus(id, "done")],
      ["project_memory", await idOf(store.addMemory({ projectId, content: "Remember", author: "ai" })), (s, id) => s.reviveMemory(id)],
      ["project_assets", await idOf(store.upsertAsset({ projectId, folder: "assets", name: "a.png", key: "k", contentType: "image/png", size: 1 })), (s, id) => s.updateAsset(id, { tags: ["logo"] })],
      ["board_columns", lanes[4].id, (s, id) => s.renameColumn(id, "Finished")],
      ["projects", await idOf(store.createProject({ name: "Borealis", slug: "borealis" })), (s, id) => s.updateProject(id, { description: "new" })],
    ];
    const rows = async () => [await driver.count("card_moves"), await driver.count("trash")], before = await rows();
    for (const [table, id, change] of late) {
      const answer = await change(new RowStore(deletedBeforeWrite(driver, table, id)), id).catch((e: Error) => `${e.name}: ${e.message}`);
      assert.equal(answer, null, `${table}: ${change}`);
      assert.equal(await change(store, id), null, `and later the same: ${table}`);
    }
    assert.deepEqual(await rows(), before, "no history of a card that is gone");
    // Who deletes what is already gone has got what they asked for, and the Bin holds it once.
    const twice = await newPage(), entry = await store.addMemory({ projectId, content: "Forget", author: "ai" });
    await new RowStore(deletedBeforeWrite(driver, "project_docs", twice.id)).deleteDoc(twice.id, twice.updatedAt);
    await new RowStore(deletedBeforeWrite(driver, "project_memory", entry.id)).deleteMemory(entry.id);
    assert.deepEqual(await rows(), before);
    // The project is still there, so this is a failure and not "not found".
    await assert.rejects(new RowStore(deletedBeforeWrite(driver, "boards", board.id)).updateProject(projectId, { name: "Atlas 2" }), /update of a missing row/);
  });

  /*
    A card on no board is not in the Bin and not found by search. So whichever of the two comes first, and at every
    step between (#card1567): the card is on a board, or in the Bin with what held it, and never in both.
  */
  t("a card that meets the deletion of its lane is on the board afterwards, in every order", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), board = (await store.listBoards(p.id))[0].id;
    const [todo] = await store.listColumns(board);
    const meetings: Array<[what: string, into: boolean, calls: number, act: (s: RowStore, card: string, doomed: string) => Promise<{ id: string } | null>]> = [
      ["moved into it", true, 4, (s, card, doomed) => s.moveCard(card, doomed, "end")],
      ["moved into it, to a place between two", true, 5, (s, card, doomed) => s.moveCard(card, doomed, 1, { note: "Go on" })],
      ["added to it", true, 4, (s, _card, doomed) => s.createCard({ columnId: doomed, title: "New" })],
      ["moved out of it", false, 4, (s, card) => s.moveCard(card, todo.id, "end")],
    ];
    for (const [what, into, calls, act] of meetings) {
      for (const turns of orders(calls, 5)) {
        const doomed = (await store.createColumn({ boardId: board, title: "Doomed" })).id;
        for (const title of ["a", "b"]) await store.createCard({ columnId: doomed, title });
        const card = (await store.createCard({ columnId: into ? todo.id : doomed, title: "Login" })).id;
        const { answers: [change, deletion], order } = await takingTurns(driver, turns, (s) => act(s, card, doomed), (s) => s.deleteColumn(doomed));
        const told = `${what}: ${order.join(", ")}`;
        assert.equal(deletion.status, "fulfilled", told);
        const there = await driver.find("cards"), lanes = new Set((await driver.find("board_columns")).map((l) => l.id));
        assert.deepEqual(there.filter((c) => !lanes.has(c.column_id)).map((c) => c.title), [], `on no board after ${told}`);
        const [bin] = await store.listTrash(), binned = (JSON.parse(String((await driver.get("trash", bin.id))!.snapshot)) as { cards: Row[] }).cards.map((c) => c.id);
        // The change was refused with a sentence, found nothing, or is stored.
        if (change.status === "rejected") assert.match(String(change.reason), /FOREIGN KEY/, told);
        const id = change.status === "fulfilled" ? (change.value as { id: string } | null)?.id : into && what !== "added to it" ? card : undefined;
        const stored = order.lastIndexOf("0 write"), before = stored >= 0 && stored < order.indexOf("1 find"); // the card was in the lane when the deletion began
        if (id) assert.deepEqual([there.some((c) => c.id === id), binned.includes(id)], into && before ? [false, true] : [true, false], told);
        else if (!into) assert.ok(binned.includes(card), told);
        assert.equal(await driver.count("card_moves"), (await driver.find("card_moves", { card_id: there.map((c) => c.id as string) })).length, `history without a card after ${told}`);
        assert.ok(await store.restoreTrash(bin.id), `the lane comes back after ${told}`);
        await store.deleteColumn(doomed);
        for (const c of await driver.find("cards")) await store.deleteCard(c.id as string);
        await store.emptyTrash();
      }
    }
  });

  t("a card that comes back from the Bin while its lane is deleted is on the board or in the Bin, in every order", async (store, driver) => {
    const board = (await store.createBoard({ title: "Spike" })).id;
    for (const turns of orders(4, 5)) {
      const doomed = (await store.createColumn({ boardId: board, title: "Doomed" })).id, { id } = await store.createCard({ columnId: doomed, title: "Login" });
      await store.deleteCard(id);
      const [bin] = await store.listTrash();
      const { answers: [restored, deletion], order } = await takingTurns(driver, turns, (s) => s.restoreTrash(bin.id), (s) => s.deleteColumn(doomed));
      const told = order.join(", ");
      assert.equal(deletion.status, "fulfilled", told);
      if (restored.status === "rejected") assert.match(String(restored.reason), /what it belonged to is gone/, told);
      const onBoard = (await store.getBoard(board))!.cards.length, binned = (await Promise.all((await store.listTrash()).map((b) => driver.get("trash", b.id)))).filter((b) => String(b!.snapshot).includes(`"id":"${id}"`)).length;
      assert.deepEqual([onBoard + binned, await driver.count("cards")], [1, onBoard], told);
      for (const c of await driver.find("cards")) await store.deleteCard(c.id as string);
      await store.emptyTrash();
    }
  });

  t("a card added while its board or its project is deleted is refused or in the Bin, and never on no board", async (store, driver) => {
    for (const [what, remove] of [["board", (s: RowStore, _project: string, board: string) => s.deleteBoard(board)], ["project", (s: RowStore, project: string) => s.deleteProject(project)]] as const) {
      for (const turns of orders(4, 5)) {
        const project = (await store.createProject({ name: "Atlas", slug: "atlas" })).id, board = (await store.listBoards(project))[0].id;
        const [todo] = await store.listColumns(board);
        const { answers: [added, deletion], order } = await takingTurns(driver, turns, (s) => s.createCard({ columnId: todo.id, title: "New" }), (s) => remove(s, project, board));
        const told = `the ${what}: ${order.join(", ")}`;
        assert.equal(deletion.status, "fulfilled", told);
        assert.deepEqual([await driver.count("cards"), await driver.count("card_moves")], [0, 0], `on no board after ${told}`);
        const binned = (await Promise.all((await store.listTrash()).map((b) => driver.get("trash", b.id)))).filter((b) => String(b!.snapshot).includes('"title":"New"')).length;
        if (added.status === "rejected") assert.match(String(added.reason), /FOREIGN KEY/, told);
        assert.equal(binned, added.status === "fulfilled" ? 1 : 0, told);
        await store.deleteProject(project);
        await store.emptyTrash();
      }
    }
  });

  t("a project that gets another name and account while somebody deletes it comes back with them (#card1675)", async (store, driver) => {
    const { id } = await store.createProject({ name: "Atlas", slug: "atlas" });
    await new RowStore(beforeWrite(driver, () => store.updateProject(id, { name: "Harbour", forgeCredentialId: "account-2" }))).deleteProject(id);
    assert.equal(await store.getProject(id), null);
    const [entry, ...others] = await store.listTrash();
    assert.deepEqual([entry.label, others], ["Harbour", []]);
    await store.restoreTrash(entry.id);
    const back = (await store.getProject(id))!;
    assert.deepEqual([back.name, back.forgeCredentialId, (await store.listBoards(id)).map((b) => b.title)], ["Harbour", "account-2", ["Harbour board"]]);
  });

  t("a card that comes into the last lane of a board while it is deleted is in the Bin, and comes back after its lane", async (store, driver) => {
    const board = (await store.createBoard({ title: "Spike" })).id, [last, ...others] = await store.listColumns(board);
    for (const lane of others) await store.deleteColumn(lane.id);
    await store.emptyTrash();
    await new RowStore(beforeWrite(driver, () => store.createCard({ columnId: last.id, title: "New" }))).deleteColumn(last.id);
    assert.deepEqual((await store.listTrash()).map((b) => [b.kind, b.label]).sort(), [["card", "New"], ["column", "To do"]]);
    const [card, lane] = (await store.listTrash()).sort((a, b) => (a.kind < b.kind ? -1 : 1));
    await assert.rejects(store.restoreTrash(card.id), RestoreBlocked);
    for (const entry of [lane, card]) await store.restoreTrash(entry.id);
    assert.deepEqual((await store.getBoard(board))?.cards.map((c) => c.title), ["New"]);
  });

  t("a card whose lane is deleted goes on in the lane that is the first by then", async (store, driver) => {
    const board = (await store.createBoard({ title: "Spike" })).id, [first, second, doomed] = await store.listColumns(board);
    // The card comes in before the deletion is stored. The first lane goes while the card is on its way there.
    const late = beforeWrite(driver, () => store.createCard({ columnId: doomed.id, title: "New" }));
    let looks = 0;
    await new RowStore(new Proxy(late, { get(d, key) {
      if (key !== "find") return Reflect.get(d, key);
      return async (table: string, where: RowWhere, opts?: FindOpts) => {
        const rows = await d.find(table, where, opts);
        if (table === "board_columns" && ++looks === 1) await store.deleteColumn(first.id);
        return rows;
      };
    } })).deleteColumn(doomed.id);
    assert.deepEqual((await store.getBoard(board))!.cards.map((c) => [c.title, c.columnId]), [["New", second.id]]);
  });

  t("a card finds its place although the one beside it is deleted in that moment", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), board = (await store.listBoards(p.id))[0].id, [todo] = await store.listColumns(board);
    const [a, b, c, d] = [await store.createCard({ columnId: todo.id, title: "a" }), await store.createCard({ columnId: todo.id, title: "b" }), await store.createCard({ columnId: todo.id, title: "c" }), await store.createCard({ columnId: todo.id, title: "d" })];
    // Two cards with one number have no place between them. All of the lane gets new ones then.
    await driver.write([a, b].map(({ id }): RowOp => ({ op: "update", table: "cards", id, patch: { position: 0 } })));
    assert.equal((await new RowStore(deletedBeforeWrite(driver, "cards", c.id)).moveCard(d.id, todo.id, 1))?.id, d.id);
    assert.deepEqual((await store.getBoard(board))!.cards.map((x) => x.title), ["a", "d", "b"]);
  });

  t("the project's board stays the same one, whichever board a card moves on", async (store) => {
    const p = await store.createProject({ name: "Two boards", slug: "two-boards" });
    const first = (await store.listBoards(p.id))[0].id, second = (await store.createBoard({ projectId: p.id, title: "Second" })).id;
    for (const board of [first, second, first]) {
      const [todo, doing] = await store.listColumns(board);
      await store.moveCard((await store.createCard({ columnId: todo.id, title: "Login" })).id, doing.id, "end");
      assert.deepEqual((await store.listBoards(p.id)).map((b) => b.id), [second, first]);
    }
  });

  t("a moved card lands where it was put, and a reader sees places 0, 1, 2… in every lane", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const board = (await store.listBoards(p.id))[0].id;
    const lanes = await store.listColumns(board);
    assert.deepEqual(lanes, (await store.getBoard(board))!.columns, "the lanes alone are the lanes of the board");
    const [todo, doing] = lanes;
    const cards = new Map<string, string>();
    for (const title of ["a", "b", "c", "d", "e", "f"]) cards.set(title, (await store.createCard({ columnId: todo.id, title })).id);
    const move = (title: string, lane: string, to: number | "end") => store.moveCard(cards.get(title)!, lane, to);
    const order = async (lane: string) => {
      const here = (await store.getBoard(board))!.cards.filter((c) => c.columnId === lane);
      assert.deepEqual(here.map((c) => c.position), here.map((_, i) => i));
      return here.map((c) => c.title).join("");
    };
    await move("a", doing.id, 0);
    await move("b", doing.id, 0);
    assert.equal(await order(doing.id), "ba", "the newest move is on top");
    await move("c", doing.id, "end");
    await move("d", doing.id, "end");
    assert.equal(await order(doing.id), "bacd");
    await move("e", doing.id, 2);
    assert.equal(await order(doing.id), "baecd", "between two cards");
    await move("d", doing.id, 0);
    assert.equal(await order(doing.id), "dbaec", "up inside its own lane");
    await move("d", doing.id, "end");
    await move("b", doing.id, 99);
    assert.equal(await order(doing.id), "aecdb", "past the last is the end");
    assert.equal(await order(todo.id), "f");
    await move("a", todo.id, 1);
    assert.equal(await order(todo.id), "fa");
    // Halving the same gap runs out of numbers after about fifty times. The order must hold.
    for (let i = 0; i < 70; i++) {
      const moved = i % 2 ? "e" : "d";
      await move(moved, doing.id, 1);
      assert.equal(await order(doing.id), i % 2 ? "decb" : "edcb", "after " + (i + 1) + " moves");
    }
  });

  t("a card is never moved to a lane that does not exist", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const board = (await store.listBoards(p.id))[0].id, [todo] = await store.listColumns(board);
    const card = await store.createCard({ columnId: todo.id, title: "Stays" });
    for (const to of [0, "end", 3] as const) await assert.rejects(store.moveCard(card.id, "Testing", to, { note: "why", by: "you" }));
    assert.deepEqual((await store.getBoard(board))!.cards.map((c) => [c.id, c.columnId]), [[card.id, todo.id]]);
    assert.deepEqual((await store.listCardMoves(card.id)).map((m) => m.kind), ["create"]);
  });

  t("a board says when one of its cards last got a line in its history", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const [board] = await store.listBoards(p.id), lanes = await store.listColumns(board.id), other = await store.createBoard({ projectId: p.id, title: "Other" });
    const time = async (id = board.id) => (await store.listBoards(p.id)).find((b) => b.id === id)!.updatedAt;
    const news = async (change: () => Promise<unknown>) => { const was = await time(); await change(); return await time() > was; };
    const { id } = await store.createCard({ columnId: lanes[0].id, title: "Login", body: "old" });
    for (const change of [
      () => store.moveCard(id, lanes[4].id, "end"),
      () => store.updateCard(id, { title: "Sign in" }),
      () => store.updateCard(id, { body: "new" }, "you", { body: "old" }),
      () => store.addCardFeedback({ cardId: id, note: "One more thing" }),
      () => store.moveCard(id, lanes[4].id, "end", { note: "Good", by: "you" }),
      () => store.createCard({ columnId: lanes[4].id, title: "Filed as done" }),
    ]) assert.equal(await news(change), true, String(change));
    for (const change of [() => store.moveCard(id, lanes[4].id, 0), () => store.updateCard(id, { title: "Sign in" })])
      assert.equal(await news(change), false, `another place, or a save that changes nothing, is no news: ${change}`);
    assert.equal(await time(other.id), other.updatedAt, "and no other board is touched");
  });

  t("the count of people's notes grows with each note, and only then", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const [todo, doing] = await store.listColumns((await store.listBoards(p.id))[0].id);
    const card = await store.createCard({ columnId: todo.id, title: "x", by: "you" });
    await store.moveCard(card.id, doing.id, 0, { note: "Claude says", by: "ai" });
    await store.moveCard(card.id, todo.id, 0, { by: "you" });
    await store.updateCard(card.id, { title: "y" }, "you");
    await store.addCardFeedback({ cardId: card.id, note: "a finding", by: "ai" });
    assert.equal(await store.countHumanNotes(), 0);
    const grows = async (act: () => Promise<unknown>) => {
      const was = await store.countHumanNotes();
      await act();
      assert.ok(await store.countHumanNotes() > was);
    };
    await grows(() => store.moveCard(card.id, doing.id, "end", { note: "please redo", by: "you" }));
    await grows(() => store.addCardFeedback({ cardId: card.id, note: "and this" }));
    await store.deleteCard(card.id);
    // Notes that come back from the bin are looked for again.
    await grows(async () => store.restoreTrash((await store.listTrash())[0].id));
    assert.deepEqual((await store.listHumanFeedback(p.id)).map((f) => f.note), ["and this", "please redo"]);
  });

  t("a note is not replaced by someone who has not seen the latest one", async (store) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" });
    const note = await store.createNote({ projectId: p.id, title: "Plan", content: "first", format: "md", tags: ["later"] });
    const saved = (await store.updateNote(note.id, { title: "Plan", content: "from one tab" }, note.updatedAt))!;
    await assert.rejects(store.updateNote(note.id, { title: "Plan", content: "from another tab" }, note.updatedAt), StaleDoc);
    assert.deepEqual(await store.findNote(note.id), saved);
    assert.deepEqual(await store.updateNote(note.id, { title: "Plan", content: "from one tab", tags: ["later"], pageNumbers: false }, note.updatedAt), saved, "sent again because the answer was lost: it is there already");
    assert.equal((await store.updateNote(note.id, { content: "from a tab of the release before" }))!.content, "from a tab of the release before");
    const held = (await store.findNote(note.id))!.updatedAt;
    const both = await Promise.allSettled(["one", "two"].map((content) => store.updateNote(note.id, { content }, held)));
    assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(await store.updateNote("gone", { content: "x" }, held), null);
  });

  t("deleting a lane or a board takes its cards and their history with it", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const extra = await store.createBoard({ projectId: p.id, title: "Spike" });
    const lanes = (await store.getBoard(extra.id))!.columns;
    const card = await store.createCard({ columnId: lanes[0].id, title: "try the other parser" });
    await store.moveCard(card.id, lanes[1].id, 0);
    await store.deleteBoard(extra.id);
    assert.equal(await store.getBoard(extra.id), null);
    assert.equal(await store.getCard(card.id), null);
    assert.deepEqual(await store.listCardMoves(card.id), [], "no history row is left pointing at a card that is gone");
    assert.equal((await store.listBoards(p.id)).length, 1, "the project's own board is untouched");
  });

  // ── the bin ────────────────────────────────────────────────────────────────

  t("a deleted project comes back exactly as it was", async (store) => {
    const project = await store.createProject({ name: "Atlas", slug: "atlas", rootPath: "/srv/atlas" });
    const [board] = await store.listBoards(project.id);
    const before = (await store.getBoard(board.id))!;
    const card = await store.createCard({ columnId: before.columns[0].id, title: "wire the importer", kind: "task" });
    await store.moveCard(card.id, before.columns[1].id, 0, { note: "started" });
    const note = await store.createNote({ projectId: project.id, title: "Decisions", content: "ship on Friday", format: "md" });
    const mem = await store.addMemory({ projectId: project.id, content: "the importer must stay idempotent", author: "ai" });
    await store.addSopStep({ projectId: project.id, text: "run the tests" });
    await store.addLog({ projectId: project.id, actor: "you", action: "asked for the importer" });
    await store.setCheatsheet({ projectId: project.id, library: "serde", content: "# serde" });
    const folders = await store.listFolders(project.id);
    const snapshotOfProject = await store.getProject(project.id);

    await store.deleteProject(project.id);
    assert.equal(await store.getProject(project.id), null, "deleting takes it out of the workspace");
    assert.equal(await store.getBoard(board.id), null);
    assert.equal(await store.getCard(card.id), null);
    assert.deepEqual(await store.listMemory(project.id), []);
    const [entry] = await store.listTrash();
    assert.equal(entry.kind, "project");
    assert.equal(entry.entityId, project.id);
    // the name is free again while it is in the bin…
    const squatter = await store.createProject({ name: "Atlas", slug: "atlas" });
    await assert.rejects(store.restoreTrash(entry.id), (e: unknown) => e instanceof RestoreBlocked, "…so a restore that would collide is refused, not half-done");
    assert.equal(await store.getProject(project.id), null);
    await store.deleteProject(squatter.id);
    const squatterEntry = (await store.listTrash()).find((x) => x.entityId === squatter.id)!;
    await store.purgeTrash(squatterEntry.id);

    const restored = await store.restoreTrash(entry.id);
    assert.equal(restored?.id, entry.id);
    assert.deepEqual(await store.getProject(project.id), snapshotOfProject, "same project, field for field");
    const after = (await store.getBoard(board.id))!;
    assert.deepEqual(after.columns, before.columns, "its board lanes are back in order");
    assert.deepEqual(after.cards.map((c) => [c.id, c.columnId, c.kind]), [[card.id, before.columns[1].id, "task"]], "and the card, in the lane it was moved to");
    assert.equal((await store.listCardMoves(card.id)).length, 2, "with its history");
    assert.deepEqual((await store.listNotes(project.id)).map((n) => n.id), [note.id]);
    assert.deepEqual((await store.listMemory(project.id)).map((m) => m.id), [mem.id]);
    assert.equal((await store.listSop(project.id)).length, 1);
    assert.equal((await store.listLog(project.id)).length, 1);
    assert.equal((await store.listCheatsheets(project.id)).length, 1);
    assert.deepEqual((await store.listFolders(project.id)).map((f) => f.path).sort(), folders.map((f) => f.path).sort());
    assert.deepEqual(await store.listTrash(), [], "a restored entry leaves the bin");
  });

  t("the text of a group and the words of a connection are not replaced by someone who has not seen the latest ones (#card1673)", async (store) => {
    const g = await store.createGroup({ name: "Shop" }), [bench, phone] = [await store.createProject({ name: "Bench", slug: "bench" }), await store.createProject({ name: "Phone", slug: "phone" })];
    const link = await store.addAppConnection({ projectId: bench.id, appRef: "shop", connectedId: phone.id, role: "Client", note: "" });
    for (const [save, held] of [
      [(text: string | null, was?: string) => store.updateGroup(g.id, { description: text }, was === undefined ? undefined : { description: was }), async () => (await store.getGroup(g.id))!.description],
      [(note: string | null, was?: string) => store.updateAppConnection(link.id, { note }, was === undefined ? undefined : { note: was }), async () => (await store.listAppConnections(bench.id))[0].note],
    ] as const) {
      await save("mine", "");
      await save("mine", "");                                          // the answer to the first one was lost
      await assert.rejects(save("of another tab", ""), StaleDoc);
      const both = await Promise.allSettled([save("of Claude", "mine"), save("of a person", "mine")]);
      assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"], "two edits that began with the same text: one is refused");
      await save(null, (await held())!);
      assert.equal(await held(), null);
      await save("written on the empty page", "");
      await save("from a tab that names no text");
      assert.equal(await held(), "from a tab that names no text");
    }
    await assert.rejects(store.updateAppConnection(link.id, { role: "Backend", note: "both" }, { role: "Website", note: "from a tab that names no text" }), StaleDoc);
    assert.equal((await store.updateAppConnection(link.id, { role: "Backend", note: "both" }, { role: "Client", note: "from a tab that names no text" }))!.role, "Backend");
    assert.deepEqual([await store.updateGroup("gone", { description: "x" }, { description: "" }), await store.updateAppConnection("gone", { note: "x" }, { note: "" })], [null, null]);
  });

  t("a connection has a role for each end, and one from before that shows its only role at both until a person changes it at one (#card1718)", async (store) => {
    for (const [inbound, want] of [[true, ["backend", "server"]], [false, ["server", "backend"]]] as const) {
      const [bench, phone] = [await store.createProject({ name: `Bench ${inbound}`, slug: `bench-${inbound}` }), await store.createProject({ name: `Phone ${inbound}`, slug: `phone-${inbound}` })];
      const both = async () => (await Promise.all([store.listAppConnections(bench.id), store.listAppConnections(phone.id)])).map((all) => all[0].role);
      const now = new Date().toISOString(), id = `old-${inbound}`;
      await store.rawWrite("app_connections", [{ id, project_id: bench.id, app_ref: "shop", connected_id: phone.id, connected_app: "", role: "backend", note: null, created_at: now, updated_at: now }]);
      assert.deepEqual(await both(), ["backend", "backend"], "nobody knows whose role it was");
      await assert.rejects(store.updateAppConnection(id, { role: "server" }, { role: "website" }, inbound), StaleDoc);
      for (let i = 0; i < 2; i++) await store.updateAppConnection(id, { role: "server" }, { role: "backend" }, inbound);   // the answer to the first one was lost
      assert.deepEqual(await both(), want, "the other end keeps what it showed");
      await assert.rejects(store.updateAppConnection(id, { role: "late" }, { role: "backend" }, inbound), StaleDoc);
      await store.updateAppConnection(id, { role: null }, { role: "backend" }, !inbound);
      assert.deepEqual(await both(), want.map((r) => (r === "backend" ? null : r)), "no role is no reason to show the other one");
    }
  });

  t("two apps of one bench that work with one project stand in the order of their names, also after one was changed (#card1718)", async (store) => {
    const [bench, phone] = [await store.createProject({ name: "Bench of two", slug: "bench-of-two" }), await store.createProject({ name: "Phone of two", slug: "phone-of-two" })];
    for (const appRef of ["stock", "shop"]) await store.addAppConnection({ projectId: bench.id, appRef, connectedId: phone.id, role: "mobile app" });
    const apps = async () => (await Promise.all([bench, phone].map((p) => store.listAppConnections(p.id)))).map((all) => all.map((c) => c.appRef).join());
    assert.deepEqual(await apps(), ["shop,stock", "shop,stock"]);
    await store.updateAppConnection((await store.listAppConnections(bench.id))[0].id, { note: "changed" });
    assert.deepEqual(await apps(), ["shop,stock", "shop,stock"]);
  });

  t("under a key that cannot be, a read finds nothing and a write is refused (#card1675)", async (store, driver) => {
    const { id } = await store.createProject({ name: "Atlas", slug: "atlas" }), strange = ["", "a/b", ".", "..", "__x__", "x".repeat(1_600)];
    for (const key of strange) {
      assert.deepEqual([await driver.get("projects", key), await store.getProject(key), await store.getProjectInfo(key)], [null, null, null], key.slice(0, 9));
      if (driver.backend === "memory") continue;    // it is empty at every start, so nothing has to move from it to another database
      await assert.rejects(driver.write([{ op: "insert", table: "projects", row: { id: key } }]), /cannot be used as a projects key|without a id/, key.slice(0, 9));
    }
    assert.deepEqual((await driver.find("projects", { id: [...strange, id] })).map((r) => r.id), [id], "the others of a list are found");
    assert.deepEqual(await driver.find("projects", { id: strange }), []);
  });

  t("what was deleted before its project stays in the Bin, waits for the project and comes back after it", async (store, driver) => {
    const project = await store.createProject({ name: "Harbour", slug: "harbour" }), other = await store.createProject({ name: "Atlas", slug: "atlas" });
    const [board] = await store.listBoards(project.id), lane = (await store.getBoard(board.id))!.columns[0];
    const card = await store.createCard({ columnId: lane.id, title: "Login" }), note = await store.createNote({ projectId: project.id, title: "Why", content: "Because." });
    const link = await store.addAppConnection({ projectId: other.id, appRef: "shop", connectedId: project.id });
    await store.deleteCard(card.id); await store.deleteNote(note.id); await store.deleteAppConnection(link.id);
    await store.deleteProject(project.id);
    const entries = new Map((await store.listTrash()).map((e) => [e.kind, e]));
    assert.deepEqual([...entries.keys()].sort(), ["card", "connection", "note", "project"]);
    for (const [kind, says] of [["card", "Its project “Harbour”"], ["note", "Its project “Harbour”"], ["connection", "The project it leads to, “Harbour”,"]] as const) {
      await assert.rejects(store.restoreTrash(entries.get(kind)!.id), (e: unknown) => e instanceof RestoreBlocked && e.message.includes(`can't come back yet. ${says} is in the Bin too.`), kind);
    }
    for (const kind of ["project", "card", "note", "connection"] as const) assert.ok(await store.restoreTrash(entries.get(kind)!.id), kind);
    assert.deepEqual([(await store.getBoard(board.id))!.cards.map((c) => [c.title, c.columnId]), (await store.listNotes(project.id)).map((n) => n.title), await store.listTrash()], [[["Login", lane.id]], ["Why"], []]);

    await store.deleteCard(card.id); await store.deleteProject(project.id);
    const whole = (await store.listTrash()).find((e) => e.kind === "project")!;
    await store.purgeTrash(whole.id); await store.forgetProject(project.id);
    assert.equal(await driver.count("trash"), 0, "deleted for good, it takes them along");
  });

  t("a connection to a project that was deleted for good does not keep the other one in the Bin", async (store) => {
    for (const end of ["it starts from", "it leads to"]) {
      const kept = await store.createProject({ name: `Atlas ${end}`, slug: `atlas-${end}` }), gone = await store.createProject({ name: `Beacon ${end}`, slug: `beacon-${end}` });
      const [from, to] = end === "it starts from" ? [kept, gone] : [gone, kept];
      await store.addAppConnection({ projectId: from.id, appRef: "shop", connectedId: to.id });
      await store.createNote({ projectId: kept.id, title: "Why", content: "Because." });
      await store.deleteProject(kept.id); await store.deleteProject(gone.id);          // the connection is in the entry of the first one
      const [whole, other] = [kept, gone].map((p) => p.id), entry = async (pid: string) => (await store.listTrash()).find((e) => e.entityId === pid)!;
      await assert.rejects(store.restoreTrash((await entry(whole)).id), (e: unknown) => e instanceof RestoreBlocked
        && e.message === `“${kept.name}” can't come back yet. It is connected to “${gone.name}”, which is in the Bin too. Restore “${gone.name}” first, then try again.`, "while the other one can come back");
      await store.purgeTrash((await entry(other)).id); await store.forgetProject(other);
      assert.ok(await store.restoreTrash((await entry(whole)).id), `the project ${end}`);
      assert.deepEqual([(await store.listNotes(whole)).map((n) => n.title), await store.listAppConnections(whole)], [["Why"], []]);
    }
  });

  t("the entry of a connection says that the project it leads to was deleted for good", async (store) => {
    const from = await store.createProject({ name: "Atlas", slug: "atlas" }), to = await store.createProject({ name: "Beacon", slug: "beacon" });
    const link = await store.addAppConnection({ projectId: from.id, appRef: "shop", connectedId: to.id });
    await store.deleteAppConnection(link.id); await store.deleteProject(to.id);
    const entry = async (id: string) => (await store.listTrash()).find((e) => e.entityId === id)!;
    await store.purgeTrash((await entry(to.id)).id); await store.forgetProject(to.id);
    await assert.rejects(store.restoreTrash((await entry(link.id)).id), (e: unknown) => e instanceof RestoreBlocked && / can't come back\. The project it leads to was deleted for good\. Delete it from the bin instead\.$/.test(e.message));
  });

  t("a project comes back when the newer one of its name was renamed", async (store) => {
    const old = await store.createProject({ name: "Harbour", slug: "harbour" });
    await store.deleteProject(old.id);
    const newer = await store.createProject({ name: "Harbour", slug: "harbour" }), [entry] = await store.listTrash();
    await assert.rejects(store.restoreTrash(entry.id), (e: unknown) => e instanceof RestoreBlocked && /Rename or remove that first/.test(e.message));
    await store.updateProject(newer.id, { name: "Harbour of today" });
    assert.ok(await store.restoreTrash(entry.id), "what the sentence said to do was done");
    assert.deepEqual([(await store.getProject(old.id))!.name, (await store.getProject(newer.id))!.name], ["Harbour", "Harbour of today"]);
    assert.notEqual((await store.getProject(old.id))!.slug, (await store.getProject(newer.id))!.slug);
  });

  t("a project binned BEFORE mind-maps were removed still restores", async (store, driver) => {
    const project = await store.createProject({ name: "Legacy", slug: "legacy" });
    await store.deleteProject(project.id);

    // Rewrite the entry into the shape the bin held back then: the project row carries both retired
    // columns, and the snapshot has a `flows` table this workspace has never had.
    const [binRow] = await driver.readAll("trash", 0, 10);
    const snapshot = JSON.parse(binRow.snapshot as string) as Record<string, Row[]>;
    snapshot.projects[0] = {
      ...snapshot.projects[0],
      dep_flow_id: "flow_old_1",
      structure_json: JSON.stringify({ summary: "three layers", groups: [], generatedAt: ISO, by: "claude" }),
    };
    snapshot.flows = [oldFlowRow(project.id)];
    await driver.writeAll("trash", [{ ...binRow, snapshot: JSON.stringify(snapshot) }]);

    await store.restoreTrash(binRow.id as string);
    assert.deepEqual(await store.getProject(project.id), project, "the project is back, minus only what no longer exists");
    const row = await driver.get("projects", project.id);
    assert.ok(row && !("dep_flow_id" in row) && !("structure_json" in row), "the retired columns are not written back");
    assert.equal((await store.listBoards(project.id)).length, 1, "with its board");
    assert.deepEqual(await store.listTrash(), []);
    assert.ok(!(await driver.tables()).includes("flows"), "restoring must not bring the retired table back");
  });

  t("a binned mind-map cannot come back — it says why and stays in the bin to be purged", async (store, driver) => {
    await driver.writeAll("trash", [{
      id: "trash_old_flow", kind: "flow", entity_id: "flow_old_1", project_id: null, label: "Checkout architecture",
      origin: "architecture", snapshot: JSON.stringify({ flows: [oldFlowRow(null)] }), deleted_by: "you", deleted_at: "2026-01-06T09:00:00.000Z",
    }]);

    await assert.rejects(store.restoreTrash("trash_old_flow"), (e: unknown) => {
      assert.ok(e instanceof RestoreBlocked, "refused as a 409 the Bin can show, not a 500");
      assert.match(e.message, /Checkout architecture/, "names the thing");
      assert.match(e.message, /Mind-maps were removed/, "names the reason");
      return true;
    });
    // "Succeeding" by restoring nothing and deleting the entry would silently lose it.
    assert.deepEqual((await store.listTrash()).map((x) => x.id), ["trash_old_flow"], "still listed");
    await store.purgeTrash("trash_old_flow");
    assert.deepEqual(await store.listTrash(), [], "and it can be cleared");
  });

  t("a project's field is not replaced by a save that began from older words", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const save = (description: string | null, was?: Record<string, unknown>) => store.updateProject(p.id, { description, homepage: "https://example.com" }, undefined, was);
    assert.equal((await save("first", { description: "" }))?.description, "first", "nothing was there");
    await assert.rejects(save("late", { description: "" }), StaleDoc);
    assert.equal((await store.getProject(p.id))?.description, "first");
    assert.equal((await save("first", { description: "" }))?.description, "first", "the same save again");
    assert.equal((await save("second", { description: "first", setupGuide: "a field this save does not change" }))?.description, "second");
    assert.equal((await save(null, { description: "second" }))?.description, null);
    assert.equal((await save("from a caller that names nothing"))?.description, "from a caller that names nothing");
    assert.equal(await store.updateProject("gone", { description: "x" }, undefined, { description: "" }), null);
  });

  t("emptying the bin reports the files it orphaned", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const asset = await store.upsertAsset({ projectId: p.id, folder: "docs", name: "spec.pdf", key: "assets/atlas/docs/spec.pdf", contentType: "application/pdf", size: 10 });
    await store.deleteAsset(asset.id);
    assert.equal((await store.listTrash())[0].kind, "asset");
    const { keys } = await store.emptyTrash();
    assert.deepEqual(keys, ["assets/atlas/docs/spec.pdf"], "the caller deletes these objects — the store only knows rows");
    assert.deepEqual(await store.listTrash(), []);
  });

  t("a file that something else still names keeps its bytes", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    // One storage name for all three, as files from before 27 Dec 2026 can have: it was made of the folder and the name.
    const plan = { projectId: p.id, folder: "docs", name: "plan.txt", key: `assets/${p.id}/docs/plan.txt`, contentType: "text/plain", size: 5 };
    await store.deleteAsset((await store.upsertAsset(plan)).id);
    await store.deleteAsset((await store.upsertAsset(plan)).id);
    const [second, first] = await store.listTrash();
    assert.deepEqual(await store.purgeTrash(first.id), { keys: [], projects: [] }, "the other entry can still bring it back");
    const live = await store.upsertAsset(plan);
    assert.deepEqual(await store.purgeTrash(second.id), { keys: [], projects: [] }, "it is in the project again");
    await store.deleteAsset(live.id);
    assert.deepEqual((await store.emptyTrash()).keys, [plan.key]);
    const file = await store.upsertDriveFile({ key: "drive/a.txt", parentId: null, name: "a.txt", contentType: "text/plain", size: 5 });
    await store.deleteDriveNode(file.id);
    assert.deepEqual(await store.purgeTrash((await store.listTrash())[0].id), { keys: [file.objectKey], projects: [] });
  });

  t("an entry of a person keeps whose it is, one of Claude's does not, and no answer holds it (#card1676)", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), [lane, next] = await store.listColumns((await store.listBoards(p.id))[0].id);
    type Who = { by: string; personId?: string };
    const mia: Who = { by: "you", personId: "u_mia" }, claude: Who = { by: "ai", personId: "u_mia" }, before: Who = { by: "you" };
    /** The word of an entry, and whose it is. What is sent out must not say the second. */
    const whose = (entries: object[], word: string) => entries.map((e) => {
      assert.doesNotMatch(JSON.stringify([e, { ...e }]), /u_mia|personId|person_id/);
      return [(e as Record<string, unknown>)[word], (e as { personId?: string }).personId];
    });

    const card = await store.createCard({ columnId: lane.id, title: "Checkout", ...mia });
    await store.updateCard(card.id, { title: "Checkout page" }, mia);
    await store.moveCard(card.id, next.id, "end", { note: "Go on", ...mia });
    await store.moveCard(card.id, next.id, "end", { note: "In the same lane", ...mia });
    await store.addCardFeedback({ cardId: card.id, note: "Good", ...mia });
    for (const who of [claude, before]) await store.addCardFeedback({ cardId: card.id, note: "Looked at it", ...who });
    await store.updateCard(card.id, { title: "Checkout" }, "you");
    const history = [["you", undefined], ["you", undefined], ["ai", undefined], ...Array(5).fill(["you", "u_mia"])];
    assert.deepEqual(whose(await store.listCardMoves(card.id), "by"), history);
    assert.deepEqual(whose(await store.listHumanFeedback(p.id), "kind"), [["feedback", undefined], ["feedback", "u_mia"], ["feedback", "u_mia"], ["move", "u_mia"]]);

    for (const [i, { by, personId }] of [mia, claude, before].entries()) {
      await store.addLog({ projectId: p.id, actor: by, personId, action: "Asked for something" });
      await store.addMemory({ projectId: p.id, author: by, personId, content: "Rounded up" });
      await store.createDriveFolder({ parentId: null, name: "Designs " + i, addedBy: by, personId });
    }
    const three = [["you", "u_mia"], ["ai", undefined], ["you", undefined]], backwards = [...three].reverse();
    assert.deepEqual(whose(await store.listLog(p.id), "actor"), backwards);
    assert.deepEqual(whose(await store.listMemory(p.id), "author"), backwards);
    assert.deepEqual(whose(await store.listDrive(null), "addedBy").sort(), [...three].sort());

    // A file belongs to whoever added it, also after an edit and a new version by somebody else.
    const put = (key: string, who: Who) => store.upsertDriveFile({ parentId: null, name: "plan.md", key, contentType: "text/markdown", size: 1, addedBy: who.by, personId: who.personId });
    const plan = await put("drive/one", mia);
    assert.deepEqual(whose([plan, (await store.editDriveFile(plan, { key: "drive/two", contentType: "text/markdown", size: 2 }))!, await put("drive/three", claude), (await store.updateDriveNode(plan.id, { name: "plan 2.md" }))!], "addedBy"), Array(4).fill(["you", "u_mia"]));

    // Everything that goes into the Bin says who put it there. Until 28 Dec 2026 all of it was the person's, also what Claude deleted.
    const app = await store.createProject({ name: "Shop", slug: "shop" }), link = await store.addAppConnection({ projectId: p.id, appRef: "sales", connectedId: app.id, connectedApp: null, role: null, note: null });
    const things: Record<string, (who: Who) => Promise<unknown>> = {
      connection: async (who) => store.deleteAppConnection(link.id, who),
      note: async (who) => store.deleteNote((await store.createNote({ projectId: p.id, title: "Note", content: "" })).id, who),
      doc: async (who) => store.deleteDoc((await store.createDoc({ projectId: p.id, kind: "dev", title: "Page", content: "" })).id, undefined, who),
      sop: async (who) => store.deleteSopStep((await store.addSopStep({ projectId: p.id, text: "Read first" })).id, who),
      roadmap: async (who) => store.deleteRoadmapItem((await store.addRoadmapItem({ projectId: p.id, title: "Later" })).id, who),
      asset: async (who) => store.deleteAsset((await store.upsertAsset({ projectId: p.id, folder: "docs", name: "logo.png", key: "assets/logo", contentType: "image/png", size: 1 })).id, who),
      drive: async (who) => store.deleteDriveNode(plan.id, who),
      card: async (who) => store.deleteCard(card.id, who),
      column: async (who) => store.deleteColumn(next.id, who),
      board: async (who) => store.deleteBoard((await store.listBoards(p.id))[0].id, who),
      project: async (who) => store.deleteProject(p.id, who),
    };
    const newest = async () => (await store.listTrash(1))[0];
    for (const [kind, remove] of Object.entries(things)) {
      await remove(kind === "note" ? claude : mia);
      const entry = await newest();
      assert.deepEqual([entry.kind, ...whose([entry], "deletedBy")[0]], [kind, ...(kind === "note" ? ["ai", undefined] : ["you", "u_mia"])]);
      if (kind === "card" || kind === "drive") await store.restoreTrash(entry.id);
    }
    // What comes back is still theirs.
    assert.deepEqual(whose(await store.listCardMoves(card.id), "by"), [], "it went with its project");
    await store.restoreTrash((await newest()).id);
    for (const kind of ["board", "column"]) await store.restoreTrash((await store.listTrash()).find((e) => e.kind === kind)!.id);
    assert.deepEqual(whose(await store.listCardMoves(card.id), "by"), history);
    assert.deepEqual(whose([(await store.getDriveNode(plan.id))!], "addedBy"), [["you", "u_mia"]]);
  });

  t("a file that takes the place of another one keeps its id, and the older one is a file of its own in the Bin (#card1581)", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" }), folder = await store.createDriveFolder({ parentId: null, name: "Designs" });
    for (const [kind, put, all] of [
      ["asset", (key: string, size: number) => store.upsertAsset({ projectId: p.id, folder: "docs", name: "plan.txt", key, contentType: "text/plain", size, by: "ai" }), () => store.listAssets(p.id)],
      ["drive", (key: string, size: number) => store.upsertDriveFile({ parentId: folder.id, name: "plan.txt", key, contentType: "text/plain", size, addedBy: "ai" }), () => store.listDrive(folder.id)],
    ] as const) {
      const at = kind === "asset" ? `assets/${p.id}` : "drive", first = await put(`${at}/one`, 1), second = await put(`${at}/two`, 2), third = await put(`${at}/three`, 3);
      assert.deepEqual(await store.unreferenced(["one", "two", "three", "four"].map((n) => `${at}/${n}`)), [`${at}/four`], "what the Bin names is in use");
      assert.deepEqual([first.replaced, second.replaced, third.replaced, second.id, third.id], [false, true, true, first.id, first.id]);
      const inBin = (await store.listTrash()).filter((e) => e.kind === kind);
      assert.deepEqual(inBin.map((e) => [e.label, e.deletedBy, e.entityId === first.id]), [["plan.txt", "ai", false], ["plan.txt", "ai", false]]);
      const gap = kind === "asset" ? "-" : " ", back = [];
      for (const e of inBin) back.push((await store.restoreTrash(e.id))?.as);
      assert.deepEqual(back, [`plan${gap}2.txt`, `plan${gap}3.txt`]);
      assert.deepEqual((await all()).map((f) => [f.name, f.size, "key" in f ? f.key : f.objectKey]).sort(), [[`plan${gap}2.txt`, 2, `${at}/two`], [`plan${gap}3.txt`, 1, `${at}/one`], ["plan.txt", 3, `${at}/three`]].sort());
      assert.deepEqual(await store.unreferenced(["one", "two", "three", "four"].map((n) => `${at}/${n}`)), [`${at}/four`]);
    }
    assert.equal(await store.freeAssetName(p.id, "docs", "plan.txt"), "plan-4.txt");
    assert.equal(await store.freeAssetName(p.id, "docs", "plan.txt", "shop"), "plan.txt", "another app of the bench");
    assert.deepEqual([await store.freeDriveName(folder.id, "plan.txt"), await store.freeDriveName(null, "plan.txt")], ["plan 4.txt", "plan.txt"]);
    assert.equal((await store.findDriveFile(folder.id, "plan 2.txt"))?.size, 2);
    assert.equal(await store.findDriveFile(null, "plan 2.txt"), null);
    assert.equal((await store.getAssetAt(p.id, "docs", "plan-2.txt"))?.size, 2);
  });

  t("nothing goes into a folder of the Drive that is not there, or into a file (#card1581)", async (store) => {
    const file = await store.upsertDriveFile({ key: "drive/a.txt", parentId: null, name: "a.txt", contentType: "text/plain", size: 5 });
    const folder = await store.createDriveFolder({ parentId: null, name: "Designs" }), before = (await store.listDrive(null)).length;
    for (const parentId of ["gone", file.id]) for (const put of [
      () => store.upsertDriveFile({ key: "drive/b.txt", parentId, name: "b.txt", contentType: "text/plain", size: 5 }),
      () => store.createDriveFolder({ parentId, name: "Inside" }), () => store.updateDriveNode(folder.id, { parentId }),
    ]) await assert.rejects(put(), /FOREIGN KEY constraint failed: drive_nodes\.parent_id/);
    assert.equal((await store.listDrive(null)).length, before);
    assert.equal((await store.updateDriveNode(file.id, { parentId: folder.id }))?.parentId, folder.id);
    assert.equal((await store.updateDriveNode(file.id, { parentId: null }))?.parentId, null);
  });

  t("an edit of a Drive file counts only while the file is as it was read (#card1581)", async (store) => {
    const file = await store.upsertDriveFile({ key: "drive/one", parentId: null, name: "a.md", contentType: "text/markdown", size: 1 });
    const edited = await store.editDriveFile(file, { key: "drive/two", contentType: "text/markdown", size: 2 });
    assert.deepEqual([edited?.id, edited?.objectKey, (await store.getDriveNode(file.id))?.objectKey], [file.id, "drive/two", "drive/two"]);
    await assert.rejects(store.editDriveFile(file, { key: "drive/three", contentType: "text/markdown", size: 3 }), StaleDoc);
    assert.equal((await store.getDriveNode(file.id))?.objectKey, "drive/two");
    await store.deleteDriveNode(file.id);
    assert.equal(await store.editDriveFile(edited!, { key: "drive/three", contentType: "text/markdown", size: 3 }), null);
  });

  t("a purge names the projects that went, and what they left in the tables can then be dropped", async (store, driver) => {
    const [atlas, billing] = [await store.createProject({ name: "Atlas", slug: "atlas" }), await store.createProject({ name: "Billing", slug: "billing" })];
    const item = (id: string, projectId: string): Row => ({ id, ref: id, project_id: projectId, kind: "task", title: "An old task", body: "words", status: "open", created_at: ISO, updated_at: ISO });
    await driver.writeAll("project_items", [item("it1", atlas.id), item("it2", billing.id)]);
    await store.deleteNote((await store.createNote({ projectId: billing.id, title: "Note", content: "x" })).id);
    await store.upsertAsset({ projectId: atlas.id, folder: "docs", name: "a.txt", key: `assets/${atlas.id}/docs/a.txt`, contentType: "text/plain", size: 5 });
    assert.equal(await store.forgetProject(atlas.id), false, "it is there");
    await store.deleteProject(atlas.id);
    // `ISO` is long ago, so this entry is the oldest whatever the clock says.
    const entry = (await driver.readAll("trash", 0, 10)).find((r) => r.entity_id === atlas.id)!;
    await driver.writeAll("trash", [{ ...entry, deleted_at: ISO }]);
    assert.deepEqual((await store.listTrash(1, "oldest")).map((e) => e.entityId), [atlas.id]);
    assert.deepEqual((await store.listTrash(1)).map((e) => e.kind), ["note"]);
    assert.equal(await store.forgetProject(atlas.id), false, "it can still be restored");
    assert.equal((await driver.readAll("project_items", 0, 10)).length, 2);

    assert.deepEqual(await store.purgeTrash(entry.id as string), { keys: [], projects: [atlas.id] }, "its files go by folder (lib/bin.ts)");
    assert.deepEqual(await store.purgeTrash(entry.id as string), { keys: [], projects: [], none: true }, "a second click finds nothing");
    // A log line that was under way when the project was deleted.
    await driver.writeAll("project_log", [{ id: "late", project_id: atlas.id, actor: "ai", action: "late", created_at: ISO }]);
    assert.equal(await store.forgetProject(atlas.id), true);
    assert.deepEqual((await driver.readAll("project_items", 0, 10)).map((r) => r.id), ["it2"]);
    assert.deepEqual(await driver.readAll("project_log", 0, 10), []);

    await store.deleteProject(billing.id);
    assert.deepEqual((await store.emptyTrash()).projects, [billing.id]);
  });

  // ── tasks & issues → cards ─────────────────────────────────────────────────

  const legacyItems = (projectId: string, laneId: string): Row[] => [
    { id: "it1", ref: "task34", project_id: projectId, kind: "task", title: "Write the runbook", body: "<p>steps</p>", status: "open", dir_ref: "docs/runbook", app_ref: null, column_id: laneId, created_at: "2026-02-01T10:00:00.000Z", updated_at: "2026-02-02T10:00:00.000Z" },
    { id: "it2", ref: "bug7", project_id: projectId, kind: "issue", title: "Crash on empty file", body: null, status: "open", dir_ref: null, app_ref: "billing", column_id: "a-lane-that-was-deleted", created_at: "2026-02-03T10:00:00.000Z", updated_at: "2026-02-03T10:00:00.000Z" },
    { id: "it3", ref: "imp3", project_id: projectId, kind: "improvement", title: "Faster cold start", body: null, status: "resolved", dir_ref: null, app_ref: null, column_id: null, created_at: "2026-02-04T10:00:00.000Z", updated_at: "2026-02-05T10:00:00.000Z" },
  ];

  t("old tasks and bugs become cards once — same #ref, right lane, right tag", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const board = (await store.getBoard((await store.listBoards(p.id))[0].id))!;
    const testing = board.columns[2];
    await driver.writeAll("project_items", legacyItems(p.id, testing.id));
    // the migration already ran (on an empty table) when this workspace was opened: run it as a
    // workspace that has NOT seen it yet would, by clearing its once-flag
    await driver.write([{ op: "delete", table: "counters", id: "items_to_cards" }]);
    await new RowStore(driver).init();

    const cards = (await store.getBoard(board.id))!.cards;
    const by = (ref: string) => cards.find((c) => c.ref === ref)!;
    assert.deepEqual(cards.map((c) => c.ref).sort(), ["bug7", "imp3", "task34"], "every item is on the board, under the ref people already wrote down");
    assert.deepEqual([by("task34").kind, by("task34").columnId, by("task34").tags], ["task", testing.id, ["docs/runbook"]], "kept its lane; the folder became a tag");
    assert.deepEqual([by("bug7").kind, by("bug7").columnId, by("bug7").appRef], ["bug", board.columns[0].id, "billing"], "an issue is a bug; its lane was gone, so open work starts in the first lane");
    assert.deepEqual([by("imp3").kind, by("imp3").columnId, by("imp3").tags], ["task", board.columns[4].id, ["improvement"]], "finished work lands in the last lane");
    assert.equal(by("task34").createdAt, "2026-02-01T10:00:00.000Z", "it is as old as it always was");
    assert.equal((await store.resolveRef("bug7"))?.type, "card", "#bug7 in an old log still resolves");
    assert.match((await store.listCardMoves(by("imp3").id))[0].note ?? "", /it was resolved/);

    await driver.write([{ op: "delete", table: "counters", id: "items_to_cards" }]);
    await new RowStore(driver).init();
    assert.equal((await store.getBoard(board.id))!.cards.length, 3, "running it again adds nothing");
    assert.equal(await driver.count("project_items"), 3, "the old rows are left exactly where they were");
  });

  t("a bin entry from before the change brings its tasks and bugs back as cards", async (store, driver) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    const board = (await store.getBoard((await store.listBoards(p.id))[0].id))!;
    await store.deleteProject(p.id);
    const [binRow] = await driver.readAll("trash", 0, 10);
    const snapshot = JSON.parse(binRow.snapshot as string) as Record<string, Row[]>;
    snapshot.project_items = legacyItems(p.id, board.columns[1].id);
    await driver.writeAll("trash", [{ ...binRow, snapshot: JSON.stringify(snapshot) }]);

    await store.restoreTrash(binRow.id as string);
    const cards = (await store.getBoard(board.id))!.cards;
    assert.deepEqual(cards.map((c) => [c.ref, c.kind]).sort(), [["bug7", "bug"], ["imp3", "task"], ["task34", "task"]]);
    assert.equal(await driver.count("project_items"), 0, "nothing is written back into the retired list");
  });

  // ── the rest of the model, briefly — each of these crosses a driver quirk ──

  t("memory is soft-deleted and revivable; per-app scoping treats 'no app' as its own scope", async (store) => {
    const p = await store.createProject({ name: "Bench", slug: "bench" });
    const own = await store.addMemory({ projectId: p.id, content: "bench-wide rule", author: "ai" });
    const scoped = await store.addMemory({ projectId: p.id, content: "billing rule", author: "ai", appRef: "billing" });
    assert.deepEqual((await store.listMemory(p.id)).map((m) => m.id), [own.id], "no app → only the project's own notes (a null filter)");
    assert.deepEqual((await store.listMemory(p.id, "billing")).map((m) => m.id), [scoped.id]);
    await store.deleteMemory(own.id);
    assert.deepEqual(await store.listMemory(p.id), []);
    assert.deepEqual((await store.listDeletedMemory(p.id)).map((m) => m.id), [own.id]);
    await store.reviveMemory(own.id);
    assert.deepEqual((await store.listMemory(p.id)).map((m) => m.id), [own.id]);
  });

  t("count says how many rows find gives, for every filter (#card1716)", async (_store, driver) => {
    const lanes = Array.from({ length: 35 }, (_, i) => `lane${i}`);
    await driver.write(lanes.flatMap((column_id, i) => [null, "sales_app"].map((app_ref, n): RowOp => ({ op: "insert", table: "cards", row: { id: `c${i}-${n}`, column_id, title: "A card", app_ref, position: i } }))));
    const filters: Array<RowWhere | undefined> = [undefined, {}, { column_id: "lane3" }, { column_id: "gone" }, { column_id: "lane3", app_ref: "sales_app" }, { column_id: "lane3", app_ref: null },
      { column_id: lanes }, { column_id: [...lanes, "lane1", "gone"], app_ref: "sales_app" }, { column_id: lanes, app_ref: null }, { column_id: [] }, { position: 2 }, { position: "2" }];
    for (const where of filters) assert.equal(await driver.count("cards", where), (await driver.find("cards", where)).length, JSON.stringify(where));
    assert.equal(await driver.count("cards", { column_id: lanes }), 70, "more lanes than one query of Firestore takes");
    assert.equal(await driver.count("never_written", { a: 1 }), 0);
    await assert.rejects(driver.count("cards", { column_id: ["lane1"], position: [1] }), /at most one list filter/);
  });

  t("the numbers of what a project holds: all its boards and apps, and only what somebody wrote (#card1716)", async (store, driver) => {
    const p = await store.createProject({ name: "Bench", slug: "bench" }), other = await store.createProject({ name: "Other", slug: "other" });
    const standard = new Set(["Read before you touch code."]), counts = () => store.countContents(p.id, standard);
    for (const projectId of [p.id, other.id]) await store.addSopStep({ projectId, text: "Read before you touch code." });
    assert.deepEqual(await counts(), { cards: 0, notes: 0, steps: 0, memory: 0, log: 0, roadmap: 0, files: 0, pages: 0, ownPages: 0, texts: 0, other: 0 }, "a new project has a board, its lanes, its folders and the standard steps");

    const boards = [(await store.listBoards(p.id))[0], await store.createBoard({ projectId: p.id, title: "Second" })];
    for (const [i, b] of boards.entries()) for (const lane of await store.listColumns(b.id)) await store.createCard({ columnId: lane.id, title: "A card", ...(i && { appRef: "sales_app" }) });
    await store.createCard({ columnId: (await store.listColumns((await store.listBoards(other.id))[0].id))[0].id, title: "Not ours" });
    await store.createNote({ projectId: p.id, title: "Plan", content: "x" });
    await store.addSopStep({ projectId: p.id, text: "Ask before a migration.", appRef: "sales_app" });
    const [, removed] = await Promise.all(["one", "two"].map((content) => store.addMemory({ projectId: p.id, content, author: "ai" })));
    await store.deleteMemory(removed.id);
    await store.addRoadmapItem({ projectId: p.id, title: "Later" });
    for (const actor of ["you", "ai"]) await store.addLog({ projectId: p.id, actor, action: "Asked for the prices" });
    await store.setCheatsheet({ projectId: p.id, library: "serde", content: "# serde" });
    await store.updateProject(p.id, { aiPhilosophy: "Small steps.", setupGuide: "" });
    await driver.writeAll("project_assets", ["a", "b"].map((id) => ({ id, project_id: p.id, name: `${id}.png`, folder: "Images", app_ref: null })));
    const page = (title: string, more = {}) => store.createDoc({ projectId: p.id, title, kind: "user", content: "text", ...more });
    await page("From the repository", { syncPath: "user documentation/one.md", sourceTime: ISO });
    await page("Its picture", { syncPath: "user documentation/screen shots/one.png", imageHash: "a".repeat(64), sourceTime: ISO });
    await page("Written here", { appRef: "sales_app" });
    // As the releases of the first week stored a page: without the columns that came later.
    await driver.writeAll("project_docs", [{ id: "old", project_id: p.id, kind: "dev", title: "Old", content: "text", app_ref: null, updated_at: ISO }]);
    assert.deepEqual(await counts(), { cards: 10, notes: 1, steps: 1, memory: 1, log: 2, roadmap: 1, files: 2, pages: 3, ownPages: 2, texts: 2, other: 1 }, "other: the second board");
    await store.createFolder({ projectId: p.id, path: "Offers" });
    await store.setIconConfig({ projectId: p.id, scope: "module", key: "src", assetId: "a" });
    await store.setProjectPalette(p.id, [{ name: "Sea", color: "#112233" }]);
    await store.addAppConnection({ projectId: p.id, appRef: "sales_app", connectedId: other.id });
    assert.deepEqual([(await counts())?.other, (await store.countContents(other.id, standard))?.other], [5, 1], "a connection counts at both of its ends");
    await store.reviveMemory(removed.id);
    assert.equal((await counts())?.memory, 2, "a note that came back counts again");
    assert.equal(await store.countContents("nope", standard), null, "no such project");
  });

  t("a list of pages holds everything but their text, in the order of the full list", async (store) => {
    const p = await store.createProject({ name: "Book", slug: "book" });
    const add = (title: string, kind: "dev" | "user", more = {}) => store.createDoc({ projectId: p.id, title, kind, content: `text of ${title}`, ...more });
    const synced = await add("Refund", "user", { syncPath: "user documentation/returns/refund.md", sourceTime: ISO });
    await add("Panel", "user", { syncPath: "user documentation/screen shots/panel.png", imageHash: "a".repeat(64) });
    await add("Design", "dev");
    const inApp = await add("Only in the app", "user", { appRef: "sales_app" });
    for (const [kind, app] of [[undefined, null], ["user", null], ["dev", null], [undefined, "sales_app"], ["dev", "sales_app"]] as const) {
      const full = await store.listDocs(p.id, kind, app);
      assert.deepEqual(await store.listDocInfo(p.id, kind, app), full.map(({ content, ...info }) => (assert.ok(content), info)));
    }
    assert.equal((await store.listDocInfo(p.id)).length, 3);
    assert.equal((await store.listDocInfo(p.id, "user", "sales_app"))[0].id, inApp.id);
    assert.equal((await store.getDoc(synced.id))?.content, "text of Refund");
  });

  t("the fingerprint of a page's text is stored with it, and counts only for the version it was made for", async (store, driver) => {
    const p = await store.createProject({ name: "Prints", slug: "prints" });
    const add = (title: string, content: string, more = {}) => store.createDoc({ projectId: p.id, title, kind: "user", content, ...more });
    // Every reading of a page with its text. A list asks for named columns, and the text is not one of them.
    let texts: string[] = [];
    const find = driver.find;
    driver.find = async (table, where, opts) => {
      const rows = await find.call(driver, table, where, opts);
      if (table === "project_docs" && !opts?.only) texts.push(...rows.map((r) => String(r.title)));
      return rows;
    };
    const look = async () => {
      texts = [];
      const all = await store.listDocs(p.id);
      texts = [];
      const seen = await store.listDocHashes(p.id);
      assert.deepEqual(seen, all.map(({ content, ...page }) => ({ ...page, hash: page.imageHash ?? sha256(content) })), "as if every text had been read");
      return texts.sort();
    };
    const plain = await add("Plain", "Größe “M” \u{1f600}\r\n"), empty = await add("Empty", ""), picture = await add("Picture", "", { imageHash: "a".repeat(64) });
    await add("In an app", "x", { appRef: "sales_app" });
    assert.deepEqual(await look(), [], "a page saved here brings its fingerprint");
    await store.updateDoc(plain.id, { content: "new text" }, plain.updatedAt);
    await store.updateDoc(empty.id, { title: "Still empty" }, empty.updatedAt);
    await store.updateDoc(picture.id, { content: "", imageHash: "b".repeat(64) }, picture.updatedAt);
    assert.deepEqual(await look(), [], "with a new text, with a new title alone, and with a new picture");
    // The release before this one goes on saving pages while both run. It knows nothing of the fingerprint.
    const later = new Date(Date.now() + 60_000).toISOString();
    await driver.write([
      { op: "update", table: "project_docs", id: plain.id, patch: { content: "saved by the older release", updated_at: later, source_time: null } },
      { op: "insert", table: "project_docs", row: { id: "old1", project_id: p.id, kind: "dev", title: "Old", content: "from before", app_ref: null, updated_at: ISO, sync_path: null, source_time: null, image_hash: null } },
    ]);
    assert.deepEqual(await look(), ["Old", "Plain"], "these two are read");
    assert.deepEqual(await look(), [], "once, and then remembered");
    assert.deepEqual([(await store.getDoc("old1"))?.updatedAt, (await store.getDoc(plain.id))?.updatedAt], [ISO, later], "and the pages are as old as they were");
    await store.updateDoc(empty.id, { title: "No text given, no version named" });
    assert.deepEqual(await look(), ["No text given, no version named"], "nobody can say which text that save kept, so it is read");
    await store.deleteDoc("old1");
    await store.restoreTrash((await store.listTrash())[0].id);
    assert.deepEqual(await look(), [], "a page back from the Bin still has it");
  });

  t("the log returns the newest entries first, however many there are", async (store) => {
    const p = await store.createProject({ name: "Atlas", slug: "atlas" });
    for (let i = 1; i <= 12; i++) await store.addLog({ projectId: p.id, actor: "ai", action: `step ${i}` });
    assert.deepEqual((await store.listLog(p.id, 3)).map((l) => l.action), ["step 12", "step 11", "step 10"]);
    assert.equal((await store.listLog(p.id)).length, 12);
  });

  t("the assets of all projects in one query are those of each project", async (store) => {
    const add = (projectId: string, name: string, appRef: string | null = null) => store.upsertAsset({ projectId, folder: "assets", name, key: "k/" + name, contentType: "image/png", size: 1, appRef });
    const [a, b] = [await store.createProject({ name: "Atlas", slug: "atlas" }), await store.createProject({ name: "Book", slug: "book" })];
    for (const [p, name] of [[a, "logo.png"], [a, "icon.png"], [b, "cover.png"]] as const) await add(p.id, name);
    await add(a.id, "of-an-app.png", "sales_app");
    const each = [...(await store.listAssets(a.id)), ...(await store.listAssets(b.id))];
    assert.deepEqual((await store.listAllAssets()).map((x) => x.id).sort(), each.map((x) => x.id).sort());
    assert.equal(each.length, 3);
  });

  t("a drive folder is deleted with everything under it, and files are found by name", async (store) => {
    const root = await store.createDriveFolder({ parentId: null, name: "Specs" });
    const sub = await store.createDriveFolder({ parentId: root.id, name: "2026" });
    const file = await store.upsertDriveFile({ key: "drive/design.md", parentId: sub.id, name: "Importer design.md", contentType: "text/markdown", size: 12 });
    await store.upsertDriveFile({ key: "drive/loose.txt", parentId: null, name: "loose.txt", contentType: "text/plain", size: 1 });
    assert.deepEqual((await store.drivePath(file.id)).map((n) => n.name), ["Specs", "2026", "Importer design.md"]);
    assert.deepEqual((await store.searchDrive("importer")).map((n) => n.id), [file.id]);
    assert.deepEqual((await store.listDrive(null)).map((n) => n.name), ["Specs", "loose.txt"], "folders first, then files");
    assert.deepEqual((await store.listDriveFiles(9)).map((n) => n.name).sort(), ["Importer design.md", "loose.txt"], "every file, from every folder");
    assert.equal((await store.listDriveFiles(1)).length, 1);
    await store.deleteDriveNode(root.id);
    assert.equal(await store.getDriveNode(file.id), null);
    assert.deepEqual((await store.listDrive(null)).map((n) => n.name), ["loose.txt"]);
  });

  t("a restored project is back in its group although a note could not be counted", async (store, driver) => {
    const p = await store.createProject({ name: "Orbit", slug: "orbit" }), g = await store.createGroup({ name: "Suite" });
    await store.updateProject(p.id, { groupId: g.id, groupRole: "backend" });
    const [todo] = await store.listColumns((await store.listBoards(p.id))[0].id);
    await store.addCardFeedback({ cardId: (await store.createCard({ columnId: todo.id, title: "x" })).id, note: "look" });
    await store.deleteProject(p.id);
    const real = driver.bump;
    driver.bump = async () => { throw new Error("the database is down"); };
    try { await store.restoreTrash((await store.listTrash())[0].id); } finally { driver.bump = real; }
    assert.deepEqual((await store.getGroup(g.id))?.members.map((m) => m.name), ["Orbit"]);
  });

  t("a project group lists its members, and deleting it releases them", async (store) => {
    const g = await store.createGroup({ name: "Storefront" });
    const api = await store.createProject({ name: "API", slug: "api" });
    const app = await store.createProject({ name: "App", slug: "app" });
    await store.updateProject(api.id, { groupId: g.id, groupRole: "backend" });
    await store.updateProject(app.id, { groupId: g.id, groupRole: "mobile" });
    assert.deepEqual((await store.getGroup(g.id))?.members.map((m) => [m.name, m.role]).sort(), [["API", "backend"], ["App", "mobile"]]);
    await store.deleteGroup(g.id);
    assert.equal((await store.getProject(api.id))?.groupId, null);
    assert.deepEqual(await store.listGroups(), []);
  });

  t("an API token is found by its hash, and refs keep counting across restarts", async (store, driver) => {
    const key = await store.createApiKey({ name: "laptop", keyHash: "h".repeat(64), prefix: "phd_abcd" });
    assert.equal((await store.findApiKeyByHash("h".repeat(64)))?.id, key.id);
    assert.equal(await store.findApiKeyByHash("nope"), null);
    await store.revokeApiKey(key.id);
    assert.equal(await store.countApiKeys(), 0, "a revoked token no longer counts");
    const a = await store.createProject({ name: "A", slug: "a" });
    const again = new RowStore(driver);          // a second instance, as after a cold start
    await again.init();
    const b = await again.createProject({ name: "B", slug: "b" });
    assert.notEqual(a.ref, b.ref, "two instances never hand out the same #ref");
  });
}
