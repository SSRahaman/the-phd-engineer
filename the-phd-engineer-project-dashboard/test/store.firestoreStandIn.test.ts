import { test } from "node:test";
import assert from "node:assert/strict";
import { FirestoreRows } from "../src/lib/store/firestore/rows";
import { FirestoreDocStore } from "../src/lib/store/firestore/docs";
import { RowStore } from "../src/lib/store/rowStore";
import { isStaleDoc } from "../src/lib/store/rows";
import type { ProjectIndex } from "../src/lib/store/types";
import { storeSuite } from "./storeSuite";
import { standInForFirestore, type FirestoreStandIn } from "./firestoreStandIn";

/*
  The data store on the FIRESTORE driver, over a stand-in for the Firestore client. It runs
  everywhere; store.firestore.test.ts runs the same suite on the emulator (firestoreStandIn.ts says
  why there are both).
*/

storeSuite({
  name: "firestore driver",
  async make() {
    const db = standInForFirestore();
    // A commit takes longer the more it holds, as on a network. So two writes of a scenario really overlap.
    db.pause = async (what, bytes) => { if (what === "commit") for (let n = 0; n <= bytes / 50_000; n++) await new Promise(setImmediate); };
    return { driver: new FirestoreRows(), close: async () => {} };
  },
});

/*
  What only this driver has to deal with: a large value lies in parts beside its row, and the row is
  written from a copy that was read a moment before. Between the two someone else can save (#card1411).
*/
async function workspace() {
  const db = standInForFirestore(), driver = new FirestoreRows(), store = new RowStore(driver);
  await store.init();
  const project = (await store.createProject({ name: "Atlas", slug: "atlas" })).id;
  return { db, driver, store, project, lanes: await store.listColumns((await store.listBoards(project))[0].id) };
}
/** Run `save`. The moment its first commit is on the way, `other` happens from beginning to end. */
async function whileSaving<T>(db: FirestoreStandIn, save: () => Promise<T>, other: () => Promise<unknown>): Promise<T> {
  let first = true;
  db.pause = async (what) => { if (what === "commit" && first) { first = false; await other(); } };
  try { return await save(); } finally { db.pause = async () => {}; }
}
/** Run `read`. Between its row and the parts of the large value, `other` happens from beginning to end. */
async function whileReading<T>(db: FirestoreStandIn, read: () => Promise<T>, other: () => Promise<unknown>): Promise<T> {
  let queries = 0;
  db.pause = async (what) => { if (what === "query" && ++queries === 2) await other(); };
  try { return await read(); } finally { db.pause = async () => {}; }
}
/** An index with this many files, about 100 bytes each. */
const indexOf = (files: number): ProjectIndex => ({
  sizeBytes: files, fileCount: files, techStack: [], features: [], libraries: [], docs: { files: [], undocumentedDirs: [] }, depGraph: { nodes: [], edges: [], sourceFiles: 0, parsedAt: "" },
  dirTree: { name: "root", path: "", size: 1, files, children: Array.from({ length: files }, (_, i) => ({ name: `File${i}.tsx`, path: `src/components/area${i % 300}/File${i}.tsx`, size: i, files: 1, children: [] })) },
});
const parts = (db: FirestoreStandIn, table: string) => [...db.docs.keys()].filter((path) => path.startsWith(`phd_${table}/`) && path.includes("/blobs/"));

test("a long lane whose deletion stops half way is deleted again, and the Bin gives every card back", async () => {
  const { db, driver, store, lanes } = await workspace(), at = "2026-01-05T10:00:00.000Z";
  const cards = Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, ref: `card${i + 1}`, column_id: lanes[0].id, title: `Card ${i}`, tags: "[]", position: i, created_at: at, updated_at: at }));
  await driver.writeAll("cards", cards);
  await driver.writeAll("card_moves", cards.flatMap(({ id }) => [1, 2, 3].map((n) => ({ id: `${id}-${n}`, card_id: id, kind: "edit", note: "Edited", by: "you", created_at: at }))));
  let commits = 0;
  db.pause = async (what) => { if (what === "commit" && ++commits === 2) throw new Error("the server was stopped"); };
  await assert.rejects(store.deleteColumn(lanes[0].id), /stopped/);
  db.pause = async () => {};
  await store.deleteColumn(lanes[0].id);
  const oldest = (await store.listTrash()).at(-1)!;
  assert.equal(oldest.origin, "Atlas board · 200 cards");
  await store.restoreTrash(oldest.id);
  assert.deepEqual([(await driver.find("cards", { column_id: lanes[0].id })).length, (await driver.find("card_moves")).length], [200, 600]);
});

test("a project deleted while its index is on the way stays deleted, and nothing of the index is left", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(9_000));
  let answer: unknown;
  await whileSaving(db, async () => { answer = await store.saveProjectIndex(project, indexOf(30_000)); }, () => store.deleteProject(project));
  assert.equal(answer, null, "the computer is told that the project is not there");
  assert.deepEqual([...db.docs.keys()].filter((path) => path.startsWith("phd_projects/")), []);
});

test("a larger index stored while its project is being deleted leaves no part of its file tree (#card1566)", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(9_000));
  // The deletion has read the project and knows one part of the tree. The next index has more of them.
  await whileSaving(db, () => store.deleteProject(project), () => store.saveProjectIndex(project, indexOf(30_000)));
  assert.deepEqual([...db.docs.keys()].filter((path) => path.startsWith("phd_projects/")), []);
  const [entry] = await store.listTrash();
  await store.restoreTrash(entry.id);
  assert.equal((await store.getProject(project))?.fileCount, 30_000, "the index that came last, whose computer was told that it is stored (#card1675)");
});

test("two computers send their index at the same moment: one is stored whole, with no part of the other", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(20_000));
  for (const [slow, quick] of [[9_000, 30_000], [30_000, 9_000]]) {
    await whileSaving(db, () => store.saveProjectIndex(project, indexOf(slow)), () => store.saveProjectIndex(project, indexOf(quick)));
    assert.deepEqual((await store.getProject(project))?.dirTree, indexOf(slow).dirTree);
    const tree = Buffer.byteLength(JSON.stringify(indexOf(slow).dirTree));
    assert.equal(parts(db, "projects").filter((path) => path.includes("/tree_json.")).length, Math.ceil(tree / 900_000));
  }
});

test("a text that outgrows its row and shrinks again reads as it was saved, with its version or without", async () => {
  const { db, store, project } = await workspace();
  const page = await store.createDoc({ projectId: project, kind: "dev", title: "Long", content: "short" });
  const note = await store.createNote({ projectId: project, title: "Long", content: "", format: "doc" });
  for (const text of ["x".repeat(800_000), "short again", "y".repeat(1_900_000), "z".repeat(800_000), "the end"]) {
    await store.updateDoc(page.id, { content: text }, (await store.getDoc(page.id))!.updatedAt);
    assert.equal((await store.listDocs(project))[0].content, text);
    const doc = { tabs: [{ id: "t", title: "Tab", pages: [{ id: "p", html: text }] }] };
    await store.updateNote(note.id, { doc });
    assert.deepEqual((await store.listNotes(project))[0].doc, doc);
    // The value is in the row or in the parts, never in both.
    for (const [table, id, column] of [["project_docs", page.id, "content"], ["project_notes", note.id, "doc_json"]]) {
      const { [column]: inRow, _blobs } = db.docs.get(`phd_${table}/${id}`)!.data as { [column: string]: unknown; _blobs?: Record<string, number> };
      assert.equal(typeof inRow === "string", text.length < 700_000, `${column} in its row`);
      assert.equal(_blobs?.[column] ?? 0, parts(db, table).length);
    }
  }
});

test("a text in parts is not replaced by an older one left in its row", async () => {
  // A page that outgrew its row and was saved with its version kept the short text there until 27 Dec 2026.
  const { db, driver, store, project } = await workspace(), long = "x".repeat(800_000);
  const page = await store.createDoc({ projectId: project, kind: "dev", title: "Long", content: long });
  const row = db.docs.get(`phd_project_docs/${page.id}`)!;
  db.docs.set(`phd_project_docs/${page.id}`, { ...row, data: { ...row.data, content: "short" } });
  await driver.write([{ op: "update", table: "project_docs", id: page.id, patch: { title: "t".repeat(100_000) } }]);
  assert.equal((await store.getDoc(page.id))?.content, long);
});

test("a short text saved while a very long one of the same page is stored is the one that stays", async () => {
  const { db, store, project } = await workspace(), long = "x".repeat(800_000);
  const page = await store.createDoc({ projectId: project, kind: "dev", title: "Guide", content: "first" });
  await whileSaving(db, () => store.updateDoc(page.id, { content: "the last words" }), () => store.updateDoc(page.id, { content: long }));
  assert.equal((await store.getDoc(page.id))?.content, "the last words");
  // A save that does not name the text leaves it, in its row or in parts.
  await whileSaving(db, () => store.updateDoc(page.id, { title: "Manual" }), () => store.updateDoc(page.id, { content: long }));
  const now = await store.getDoc(page.id);
  assert.deepEqual([now?.title, now?.content === long], ["Manual", true]);
});

test("who reads a very long text while it is replaced gets one of the two, whole", async () => {
  const { db, store, project } = await workspace(), docOf = (html: string) => ({ tabs: [{ id: "t", title: "Tab", pages: [{ id: "p", html }] }] });
  const note = await store.createNote({ projectId: project, title: "Long", content: "", format: "doc" });
  for (const [before, after] of [[1_900_000, 750_000], [750_000, 1_900_000], [1_900_000, 10]]) {
    await store.updateNote(note.id, { doc: docOf("a".repeat(before)) });
    const [seen] = await whileReading(db, () => store.listNotes(project), () => store.updateNote(note.id, { doc: docOf("b".repeat(after)) }));
    assert.equal(seen.doc?.tabs[0].pages[0].html === "b".repeat(after), true, `from ${before} to ${after}`);
  }
});

test("a project deleted between its row and its file tree is not found, and no failure of the server", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(300));
  assert.equal(await whileReading(db, () => store.updateProject(project, { description: "late" }), () => store.deleteProject(project)), null);
});

test("an entry of the Bin that somebody deletes for good while it is read is no longer there (#card1655)", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(9_000));
  await store.deleteProject(project);
  const [entry] = await store.listTrash();
  assert.equal(await whileReading(db, () => store.restoreTrash(entry.id), () => store.purgeTrash(entry.id)), null);
});

/*
  More than 400 rows go in several commits, and the entry of the Bin is there after the first one. So somebody can press Restore
  while the deletion still goes on, and the server can stop half way through either of them (#card1655).
*/
const AT = "2026-01-05T10:00:00.000Z";
/** A project with 1,000 cards and a note, and a folder with 900 files: how each is deleted, and what is there of it. */
async function large() {
  const w = await workspace(), { driver, store, project, lanes } = w;
  await driver.writeAll("cards", Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, ref: `card${i + 1}`, column_id: lanes[0].id, title: `Card ${i}`, tags: "[]", position: i, created_at: AT, updated_at: AT })));
  await store.createNote({ projectId: project, title: "Prices", content: "x" });
  const folder = (await store.createDriveFolder({ parentId: null, name: "Plans" })).id;
  await driver.writeAll("drive_nodes", Array.from({ length: 900 }, (_, i) => ({ id: `f${i}`, parent_id: folder, kind: "file", name: `${i}.txt`, object_key: `drive/${i}`, content_type: "text/plain", size: 1, created_at: AT, updated_at: AT })));
  const count = async (...tables: string[]) => (await Promise.all(tables.map((t) => driver.find(t)))).map((rows) => rows.length);
  return { ...w, things: [
    { what: "a project", id: project, whole: [1, 1, lanes.length, 1000, 1], remove: () => store.deleteProject(project), there: () => count("projects", "boards", "board_columns", "cards", "project_notes") },
    { what: "a folder", id: folder, whole: [901], remove: () => store.deleteDriveNode(folder), there: () => count("drive_nodes") },
  ] };
}
const entryOf = async (store: RowStore, thing: string) => (await store.listTrash()).filter((e) => e.entityId === thing);
/** Counts the commits from here on, and does `then` before the one of this number. */
const beforeCommit = (db: FirestoreStandIn, nth: number, then: () => Promise<unknown>) => {
  let commits = 0;
  db.pause = async (what) => { if (what === "commit" && ++commits === nth) { db.pause = async () => {}; await then(); } };
};

test("Restore while the thing is still being deleted is refused, and nothing of it is lost (#card1655)", async () => {
  const { db, store, things } = await large();
  for (const { what, id, whole, remove, there } of things) for (const nth of [2, 3]) {
    let said = "";
    beforeCommit(db, nth, async () => { said = await store.restoreTrash((await entryOf(store, id))[0].id).then(() => "restored", (e: Error) => e.message); });
    await remove();
    assert.match(said, /is still being deleted\. Try again in a few minutes\./, `${what}, before commit ${nth}`);
    const [entry, ...others] = await entryOf(store, id);
    assert.deepEqual([others, (await store.listTrash()).length], [[], 1], `${what}: one entry holds all of it`);
    await store.restoreTrash(entry.id);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], what);
  }
});

test("a large project that is renamed while it is being deleted comes back with the new name and every card, from one entry (#card1675)", async () => {
  const { db, store, things: [{ id, whole, remove, there }] } = await large();
  for (const nth of [1, 2, 3]) {
    beforeCommit(db, nth, async () => { await store.updateProject(id, { name: `Name ${nth}` }); });
    await remove();
    const [entry, ...others] = await entryOf(store, id);
    assert.deepEqual([entry.label, entry.origin, others], [`Name ${nth}`, "1 board · 1,000 cards · 1 note", []], `before commit ${nth}`);
    await store.restoreTrash(entry.id);
    assert.deepEqual([(await store.getProject(id))!.name, (await store.listBoards(id))[0].title, await there(), await store.listTrash()], [`Name ${nth}`, `Name ${nth} board`, whole, []], `before commit ${nth}`);
  }
});

test("a large project that gets a logo, colours or no group while it is being deleted is deleted whole, and keeps them (#card1675)", async () => {
  // None of these writes a new version of the project, and its row is a newer one all the same.
  const { db, store, driver, things: [{ id, whole, remove, there }] } = await large();
  const seen = async () => { const p = (await driver.get("projects", id))!; return [p.logo_asset_id, p.palette_json, p.group_id ?? null]; };
  for (const nth of [1, 2, 3]) for (const [change, holds] of [
    [() => store.setProjectLogo(id, `logo-${nth}`), [`logo-${nth}`]],
    [() => store.setProjectPalette(id, [{ name: `Blue ${nth}`, color: "#0000ff" }]), [`logo-${nth}`, `[{"name":"Blue ${nth}","color":"#0000ff"}]`]],
    [async () => store.deleteGroup((await store.getProject(id))!.groupId!), [`logo-${nth}`, `[{"name":"Blue ${nth}","color":"#0000ff"}]`, null]],
  ] as Array<[() => Promise<unknown>, unknown[]]>) {
    await store.updateProject(id, { groupId: (await store.createGroup({ name: "Shop" })).id });
    beforeCommit(db, nth, async () => { await change(); });
    await remove();
    const [entry, ...others] = await entryOf(store, id);
    assert.deepEqual([entry.origin, others, await there()], ["1 board · 1,000 cards · 1 note", [], [0, 0, 0, 0, 0]], `before commit ${nth}`);
    await store.restoreTrash(entry.id);
    assert.deepEqual([await there(), await store.listTrash(), (await seen()).slice(0, holds.length)], [whole, [], holds], `before commit ${nth}`);
  }
});

test("a thing that is still being deleted is not deleted for good before that is done, and then with all of its files (#card1664)", async () => {
  const { db, store, things } = await large();
  for (const { what, id, whole, remove, there } of things) for (const nth of [2, 3]) {
    const small = (await store.createDriveFolder({ parentId: null, name: "Empty folder" })).id;
    await store.deleteDriveNode(small);
    let said = "", left: number | undefined;
    beforeCommit(db, nth, async () => {
      said = await store.purgeTrash((await entryOf(store, id))[0].id).then(() => "purged", (e: Error) => e.message);
      left = (await store.emptyTrash()).left;
    });
    await remove();
    assert.match(said, /is still being deleted\. Try again in a few minutes\./, `${what}, before commit ${nth}`);
    assert.deepEqual([left, (await store.listTrash()).map((e) => e.entityId)], [1, [id]], `${what}: Empty takes the other entry and leaves this one`);
    await store.restoreTrash((await entryOf(store, id))[0].id);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], what);
  }
  await things[1].remove();
  const gone = await store.purgeTrash((await entryOf(store, things[1].id))[0].id);
  assert.deepEqual([gone.keys.length, gone.left], [900, undefined], "once all of it is deleted, every file of the folder goes");
});

test("a restore or a deletion that the server broke off between two commits is finished by Restore (#card1655)", async () => {
  const { db, driver, store, things } = await large(), stop = async () => { throw new Error("the server was stopped"); };
  for (const { what, id, whole, remove, there } of things) {
    await remove();
    const [entry] = await entryOf(store, id);
    beforeCommit(db, 2, stop);
    await assert.rejects(store.restoreTrash(entry.id), /stopped/);
    assert.notDeepEqual(await there(), whole, `${what} is there in part`);
    await store.restoreTrash(entry.id);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], `${what}: a restore that broke off goes on at once`);
    // A deletion that broke off looks like one that still goes on, so it takes a while until Restore brings all of it back.
    beforeCommit(db, 3, stop);
    await assert.rejects(remove(), /stopped/);
    const [half] = await entryOf(store, id);
    await assert.rejects(store.restoreTrash(half.id), /still being deleted/);
    await driver.write([{ op: "update", table: "trash", id: half.id, patch: { deleted_at: new Date(Date.now() - 11 * 60_000).toISOString() } }]);
    await store.restoreTrash(half.id);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], `${what}: a deletion that broke off is undone`);
  }
});

test("an entry whose thing came back in part is not deleted for good, because it alone holds the rest (#card1664)", async () => {
  const { db, driver, store, things } = await large(), stop = async () => { throw new Error("the server was stopped"); };
  const purge = (id: string) => store.purgeTrash(id).then((gone) => `gone, with ${gone.keys.length} files`, (e: Error) => e.message);
  for (const { what, id, whole, remove, there } of things) {
    await remove();
    const [entry] = await entryOf(store, id);
    beforeCommit(db, 2, stop);
    await assert.rejects(store.restoreTrash(entry.id), /stopped/);
    assert.match(await purge(entry.id), /^Not all of “.+” is back yet\. Choose Restore again/, what);
    const small = (await store.createDriveFolder({ parentId: null, name: "Empty folder" })).id;
    await store.deleteDriveNode(small);
    assert.deepEqual([(await store.emptyTrash()).left, (await store.listTrash()).map((e) => e.entityId)], [1, [id]], `${what}: Empty takes the other entry and leaves this one`);
    await store.restoreTrash(entry.id);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], what);

    // The same while the restore still goes on. The files that were not back yet lost their bytes.
    await remove();
    let said = "";
    const [again] = await entryOf(store, id);
    beforeCommit(db, 2, async () => { said = await purge(again.id); });
    await store.restoreTrash(again.id);
    assert.match(said, /^Not all of/, `${what}, in the same moment`);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], `${what}, in the same moment`);
  }
  await things[1].remove();
  const [old] = await entryOf(store, things[1].id);
  beforeCommit(db, 2, stop);
  await assert.rejects(store.restoreTrash(old.id), /stopped/);
  await driver.write([{ op: "update", table: "trash", id: old.id, patch: { restoring: new Date(Date.now() - 25 * 3_600_000).toISOString() } }]);
  assert.match(await purge(old.id), /^gone/, "a day later it can leave the Bin, or the nightly run would never get it out");
});

test("a restore that begins while its entry is deleted for good keeps every file (#card1664)", async () => {
  const { db, driver, store, things: [, folder] } = await large(), tick = () => new Promise(setImmediate);
  for (const how of ["one", "all", "one file among many folders"]) {
    // The rows come back in the order of their ids, so the file is among the last.
    if (how.endsWith("folders")) await driver.write((await driver.find("drive_nodes", { kind: "file" })).filter((r) => r.id !== "f99").map((r) => ({ op: "update" as const, table: "drive_nodes", id: String(r.id), patch: { kind: "folder", object_key: null } })));
    await folder.remove();
    const [entry] = await entryOf(store, folder.id);
    let restored: Promise<unknown> = Promise.resolve(), commits = 0, purged = false;
    // The purge has read the entry. Before it is deleted, the first rows of a restore are stored. The others come when the purge is done.
    db.pause = async (what) => {
      if (what !== "commit") return;
      const nth = ++commits;
      if (nth === 1) { restored = store.restoreTrash(entry.id); while (commits < 3) await tick(); }
      if (nth > 2) while (!purged) await tick();
    };
    const gone = await (how === "all" ? store.emptyTrash() : store.purgeTrash(entry.id));
    purged = true;
    await restored;
    db.pause = async () => {};
    assert.deepEqual([await folder.there(), gone.keys, gone.later, await store.listTrash()], [folder.whole, [], true, []], how);
  }
});

test("the entry of a deletion that broke off is not deleted for good, because it alone holds what is gone (#card1664)", async () => {
  const { db, driver, store, things } = await large();
  const purge = (id: string) => store.purgeTrash(id).then(() => "gone", (e: Error) => e.message);
  for (const { what, id, whole, remove, there } of things) {
    const cut = async (ago: number) => {
      beforeCommit(db, 3, async () => { throw new Error("the server was stopped"); });
      await assert.rejects(remove(), /stopped/);
      const [half] = await entryOf(store, id);
      await driver.write([{ op: "update", table: "trash", id: half.id, patch: { deleted_at: new Date(Date.now() - ago).toISOString() } }]);
      return half.id;
    };
    const half = await cut(11 * 60_000);
    assert.match(await purge(half), /^A part of “.+” is still there, because its deletion was stopped half way\. Choose Restore to get all of it back\. To delete it for good, delete that part first\.$/, what);
    await assert.rejects(store.emptyTrash(), /^RestoreBlocked: A part of/, what);
    await store.restoreTrash(half);
    assert.deepEqual([await there(), await store.listTrash()], [whole, []], `${what}: Restore brings all of it back`);
    // Who does not want it deletes it once more, as the message says. Then both entries can go.
    await cut(11 * 60_000);
    await remove();
    assert.deepEqual([(await store.emptyTrash()).left, await there(), await store.listTrash()], [undefined, whole.map(() => 0), []], what);
  }
});

test("what is deleted again while it comes back is all in the Bin, and nothing of it on no page (#card1655)", async () => {
  const { db, store, things } = await large();
  for (const { what, id, whole, remove, there } of things) for (const nth of [2, 3]) {
    await remove();
    const [older] = await entryOf(store, id);
    beforeCommit(db, nth, remove);
    await assert.rejects(store.restoreTrash(older.id), /was deleted again while it came back\. .*Restore the newest one first, then this one\./, `${what}, before commit ${nth}`);
    const newer = (await entryOf(store, id)).find((e) => e.id !== older.id)!;
    await store.restoreTrash(newer.id);
    await store.restoreTrash(older.id);
    assert.deepEqual(await there(), whole, `${what}, before commit ${nth}`);
    for (const e of await store.listTrash()) await store.purgeTrash(e.id);
  }
});

test("a value whose part is really missing is an error after a few tries, not a cut text", async () => {
  const { db, store, project } = await workspace();
  await store.saveProjectIndex(project, indexOf(9_000));
  const reads = async (look: () => Promise<unknown>) => { const before = db.reads; await look(); return db.reads - before; };
  const once = await reads(() => store.getProject(project));
  db.docs.delete(parts(db, "projects").find((path) => path.includes("/tree_json."))!);
  assert.equal(await reads(() => assert.rejects(store.getProject(project), /a stored value is incomplete/)), 3 * once);
});

test("a description is not refused because its card got another place meanwhile", async () => {
  const { db, driver, store, lanes } = await workspace();
  const card = await store.createCard({ columnId: lanes[0].id, title: "Login", body: "first" });
  const saved = await whileSaving(db, () => store.updateCard(card.id, { body: "second" }, "you", { body: "first" }), () => driver.write([{ op: "update", table: "cards", id: card.id, patch: { position: 7 } }]));
  assert.equal(saved?.body, "second");
  const now = await store.getCard(card.id);
  assert.deepEqual([now?.body, now?.position], ["second", 7]);
});

test("the largest index the agent sends goes in one commit, beside a full row, also the second time", async () => {
  const { db, store, project } = await workspace(), letters = String.fromCodePoint(0x915).repeat(20_000); // what the form takes, three bytes each
  await store.updateProject(project, { description: letters, setupGuide: letters, aiPhilosophy: letters, uiPhilosophy: letters });
  const index = indexOf(62_000), size = Buffer.byteLength(JSON.stringify(index));
  assert.ok(size > 6_500_000 && size < 7_000_000, `the agent sends at most 7,000,000 bytes, this is ${size}`);
  const commits: number[] = [];
  let first = true;
  db.pause = async (what, bytes) => {
    if (what !== "commit") return;
    commits.push(bytes);
    if (first) { first = false; await store.updateProject(project, { homepage: "https://example.com" }); }
  };
  await store.saveProjectIndex(project, index);
  assert.deepEqual(commits.map((bytes) => bytes > size), [true, false, true], "the index, what was saved meanwhile, the index again");
  const now = await store.getProject(project);
  assert.deepEqual([now?.homepage, now?.setupGuide === letters, now?.fileCount], ["https://example.com", true, index.fileCount]);
});

test("a save that is turned away again and again gives up and says so", async () => {
  const { db, store, project } = await workspace();
  let tries = 0, others = false;
  db.pause = async (what) => {
    if (what !== "commit" || others) return;
    others = true;
    await store.updateProject(project, { description: `saved ${++tries}` });
    others = false;
  };
  await assert.rejects(store.saveProjectIndex(project, indexOf(10)), (e) => {
    assert.match(String(e), /was not saved/);
    return !isStaleDoc(e);
  });
  assert.ok(tries > 1 && tries <= 10, `${tries} tries`);
  db.pause = async () => {};
  const now = await store.getProject(project);
  assert.deepEqual([now?.description, now?.fileCount], [`saved ${tries}`, null], "what the others saved is there, and nothing of the index");
});

test("a folder of 900 files, two of which are replaced or moved away while it is deleted: one entry brings all of the others back (#card1581)", async () => {
  for (const what of ["replaced", "moved"]) {
    const { db, driver, store } = await workspace(), at = "2026-01-05T10:00:00.000Z";
    const [folder, other] = await Promise.all(["Plans", "Other"].map(async (name) => (await store.createDriveFolder({ parentId: null, name })).id));
    await driver.writeAll("drive_nodes", Array.from({ length: 900 }, (_, i) => ({ id: `f${i}`, parent_id: folder, kind: "file", name: `f${i}.txt`, object_key: `drive/f${i}`, content_type: "text/plain", size: 5, color: null, added_by: "you", created_at: at, updated_at: at })));
    const change = (id: string) => (what === "moved" ? store.updateDriveNode(id, { parentId: other }) : store.upsertDriveFile({ parentId: folder, name: `${id}.txt`, key: `drive/new-${id}`, contentType: "text/plain", size: 5 }));
    // The rows go from the last id to the first, about 400 in a commit, so "f1" and "f10" are in the third one. It is refused when
    // 800 rows are gone. The only commit of the next try is refused as well, and stores nothing.
    const during = ["", "f1", "", "f10"];
    let commits = 0, busy = false;
    db.pause = async (step) => {
      if (step !== "commit" || busy) return;
      busy = true;
      const id = during[commits++];
      if (id) await change(id);
      busy = false;
    };
    await store.deleteDriveNode(folder);
    db.pause = async () => {};
    assert.equal(commits, 5, "three of the first try, one of the second, one of the third");
    const whole = (await store.listTrash()).filter((e) => e.label === "Plans"), count = what === "moved" ? 898 : 900;
    assert.deepEqual(whole.map((e) => e.origin), [`top of the Drive · folder with ${count} items`], what);
    await store.restoreTrash(whole[0].id);
    const files = await Promise.all(["f1", "f10"].map((id) => store.getDriveNode(id)));
    assert.equal((await store.listDrive(folder)).length, count);
    assert.deepEqual(files.map((f) => [f?.parentId, f?.objectKey]), what === "moved" ? [[other, "drive/f1"], [other, "drive/f10"]] : [[folder, "drive/new-f1"], [folder, "drive/new-f10"]]);
  }
});

test("a file that is deleted while the look for unused bytes runs keeps them: they are in the Bin by then (#card1581)", async () => {
  const { driver, store } = await workspace(), find = driver.find.bind(driver);
  const file = await store.upsertDriveFile({ parentId: null, name: "a.txt", key: "drive/a", contentType: "text/plain", size: 5 });
  driver.find = async (table, ...how) => {
    const rows = await find(table, ...how);
    if (table === "trash") { driver.find = find; await store.deleteDriveNode(file.id); }
    return rows;
  };
  assert.deepEqual(await store.unreferenced(["drive/nobody", "drive/a"]), ["drive/nobody"]);
  assert.equal((await store.listTrash())[0].label, "a.txt");
});

test("a file whose answer gets lost is stored once, and the Bin has only what was there before (#card1581)", async () => {
  const { db, store, project } = await workspace(), folder = (await store.createDriveFolder({ parentId: null, name: "Plans" })).id;
  const send = { drive: (key: string) => store.upsertDriveFile({ parentId: folder, name: "plan.txt", key, contentType: "text/plain", size: 5 }),
    asset: (key: string) => store.upsertAsset({ projectId: project, folder: "docs", name: "plan.txt", key, contentType: "text/plain", size: 5 }) };
  for (const [kind, save] of Object.entries(send)) {
    const kept: string[] = [];
    for (const n of [1, 2, 3]) {
      let lost = false;
      db.loses = (paths) => !lost && (lost = paths.some((p) => /drive_nodes|project_assets/.test(p)));
      const { replaced } = await save(`${kind}/${n}`);
      assert.deepEqual([lost, replaced], [true, n > 1]);
      if (n > 1) kept.push(`${kind}/${n - 1}`);
    }
    const [now] = kind === "drive" ? (await store.listDrive(folder)).map((f) => f.objectKey) : (await store.listAssets(project, "docs")).map((a) => a.key);
    const inBin = (await store.rawRead("trash", 0, 10)).filter((t) => t.kind === kind).map((t) => (Object.values(JSON.parse(String(t.snapshot))) as Array<Array<{ object_key: string }>>)[0][0].object_key);
    assert.deepEqual([now, inBin.sort()], [`${kind}/3`, kept]);
  }
});

test("an ordinary save reads and writes a few rows and no list", async () => {
  const { db, store, project, lanes } = await workspace();
  const card = (await store.createCard({ columnId: lanes[0].id, title: "Login", body: "first" })).id;
  const costs = async (save: () => Promise<unknown>) => { const { reads, writes } = db; await save(); return [db.reads - reads, db.writes - writes]; };
  // Read: the card, its lane, and the card once more by the driver. Written: the card, its history, the time of its board.
  assert.deepEqual(await costs(() => store.updateCard(card, { title: "Sign in" }, "you")), [3, 3]);
  assert.deepEqual(await costs(() => store.updateCard(card, { body: String.fromCodePoint(0x915).repeat(40_000) })), [3, 3], "a very long text costs the same");
  assert.deepEqual(await costs(() => store.addCardFeedback({ cardId: card, note: "Looked at it", by: "ai" })), [3, 3]);
  assert.deepEqual(await costs(() => store.updateCard(card, { title: "Sign in" }, "you")), [2, 1], "nothing changed, so there is nothing to tell the board");
  // Written as well: the lane it goes to, so that nothing is stored when the lane is deleted in that moment (#card1567).
  assert.deepEqual(await costs(() => store.moveCard(card, lanes[1].id, 0)), [4, 4]);
  assert.deepEqual(await costs(() => store.updateProject(project, { description: "words" })), [2, 1]);
  // Files (#card1581). Read: what has the name. Then the older version is read once more, and written into the Bin in two parts,
  // with the name of its folder, which is one more read for each folder above it (#card1655).
  const folder = (await store.createDriveFolder({ parentId: null, name: "Plans" })).id;
  const send = (name: string, key: string) => store.upsertDriveFile({ parentId: folder, name, key, contentType: "text/plain", size: 5 });
  assert.deepEqual(await costs(() => send("a.txt", "drive/a1")), [2, 2]);
  assert.deepEqual(await costs(() => send("a.txt", "drive/a2")), [4, 4]);
  for (const n of [1, 2, 3]) await send(`b${n}.txt`, `drive/b${n}`);
  // The folder, its four files, each file once more by the driver, and a look for one that came in meanwhile. No query for each file.
  assert.deepEqual(await costs(() => store.deleteDriveNode(folder)), [10, 7]);
});

test("a count asks Firestore for the number and reads no row, also for more lanes than one question takes (#card1716)", async () => {
  const { db, driver } = await workspace(), docs = new FirestoreDocStore();
  const lanes = Array.from({ length: 31 }, (_, i) => `lane-${i}`);
  await driver.write(Array.from({ length: 62 }, (_, i) => ({ op: "insert" as const, table: "cards", row: { id: `c${i}`, column_id: lanes[i % 31], title: "x", position: i } })));
  for (const [i, projectId] of ["atlas", "atlas", null].entries()) await docs.set("claudeSessions", `s${i}`, { projectId, title: "Made up" });
  const before = db.reads;
  assert.equal(await driver.count("cards", { column_id: lanes }), 62);
  assert.equal(await docs.count("claudeSessions", { projectId: "atlas" }), 2);
  assert.equal(db.reads - before, 3, "two questions about the lanes, one about the conversations");
});
