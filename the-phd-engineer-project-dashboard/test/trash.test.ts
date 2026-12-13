import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteStore } from "../src/lib/store/sqlite";
import { SQLITE_SCHEMA, SQLITE_MIGRATIONS } from "../src/lib/store/schema";
import { RestoreBlocked } from "../src/lib/store/trashErrors";
import { restorableTables, retiredFeatureOf, liveColumns } from "../src/lib/store/rawRows";

/*
  Tests for the BIN surviving a schema that has since SHRUNK.

  >>> WHY these: the bin does not store "a project" — it stores the raw rows that were deleted,
  frozen as they were that day, and a restore replays them. Mind-maps and the Structure tab were
  removed after bins had already been filled, so three things are out in the world that the
  current schema knows nothing about: the `flows` table, `projects.dep_flow_id` and
  `projects.structure_json`. A replay that names any of them fails with "no such table" or
  "has no column named" — and the person's project stays stuck in the bin behind an error they
  can do nothing about. The app never DROPs, so an older database file still HAS all three, and
  it must keep opening and working untouched.

  >>> WHY a real store here, when the other suites are pure: every failure above is an SQL error,
  and only a database can raise one. SqliteStore on ":memory:" needs no server, no network and no
  framework — the same zero-setup rule as test/pure.test.ts, kept.
*/

type Row = Record<string, unknown>;

async function freshStore(file = ":memory:"): Promise<SqliteStore> {
  const store = new SqliteStore(file);
  await store.init();
  return store;
}

/** The one bin entry a test just made, as its raw row (the snapshot is a JSON string on it). */
async function onlyBinRow(store: SqliteStore): Promise<Row> {
  const rows = await store.rawRead("trash", 0, 10);
  assert.equal(rows.length, 1, "expected exactly one entry in the bin");
  return rows[0];
}

/** What a mind-map row looked like while the `flows` table existed. */
const oldFlowRow = (projectId: string | null): Row => ({
  id: "flow_old_1", project_id: projectId, title: "Dependency map", kind: "mindmap",
  scene: JSON.stringify({ nodes: [], edges: [] }), created_at: "2026-01-05T10:00:00.000Z", updated_at: "2026-01-05T10:00:00.000Z",
});

// ── the schema itself ────────────────────────────────────────────────────────

test("schema: a new database is given no trace of mind-maps or the structure map", () => {
  const everything = [SQLITE_SCHEMA, ...SQLITE_MIGRATIONS].join("\n");
  assert.doesNotMatch(everything, /\bflows\b/, "no flows table, index or migration");
  assert.doesNotMatch(everything, /dep_flow_id|structure_json/, "neither retired projects column");
});

test("schema: nothing is ever dropped — an upgrade must not destroy what a downgrade would need", () => {
  assert.doesNotMatch([SQLITE_SCHEMA, ...SQLITE_MIGRATIONS].join("\n"), /\bDROP\b/i);
});

// ── a project through the bin ────────────────────────────────────────────────

test("bin: a deleted project comes back exactly as it was", async () => {
  const store = await freshStore();
  const project = await store.createProject({ name: "Atlas", slug: "atlas", rootPath: "/srv/atlas" });
  const [board] = await store.listBoards(project.id);
  const before = await store.getBoard(board.id);
  assert.ok(before && before.columns.length > 0, "a project is created with a board and its lanes");
  const card = await store.createCard({ columnId: before.columns[0].id, title: "wire the importer" });
  const item = await store.createProjectItem({ projectId: project.id, kind: "task", title: "write the runbook" });
  const note = await store.createNote({ projectId: project.id, title: "Decisions", content: "ship on Friday", format: "md" });

  await store.deleteProject(project.id);
  assert.equal(await store.getProject(project.id), null, "deleting takes it out of the workspace");
  const [entry] = await store.listTrash();
  assert.equal(entry.kind, "project");
  assert.equal(entry.entityId, project.id);

  const restored = await store.restoreTrash(entry.id);
  assert.equal(restored?.id, entry.id);
  assert.deepEqual(await store.getProject(project.id), project, "same project, field for field");
  const after = await store.getBoard(board.id);
  assert.deepEqual(after?.columns, before.columns, "its board lanes are back in order");
  assert.deepEqual(after?.cards.map((c) => c.id), [card.id], "and the card on them");
  assert.deepEqual((await store.listProjectItems(project.id)).map((i) => i.id), [item.id]);
  assert.deepEqual((await store.listNotes(project.id)).map((n) => n.id), [note.id]);
  assert.deepEqual(await store.listTrash(), [], "a restored entry leaves the bin");
});

test("bin: a project binned BEFORE the removal still restores on a new database", async () => {
  const store = await freshStore();
  const project = await store.createProject({ name: "Legacy", slug: "legacy" });
  await store.deleteProject(project.id);

  // Rewrite the entry into the shape the bin held back then: the project row carries both retired
  // columns, and the snapshot has a `flows` table this database was never given.
  const binRow = await onlyBinRow(store);
  const snapshot = JSON.parse(binRow.snapshot as string) as Record<string, Row[]>;
  snapshot.projects[0] = {
    ...snapshot.projects[0],
    dep_flow_id: "flow_old_1",
    structure_json: JSON.stringify({ summary: "three layers", groups: [], generatedAt: "2026-01-05T10:00:00.000Z", by: "claude" }),
  };
  snapshot.flows = [oldFlowRow(project.id)];
  await store.rawWrite("trash", [{ ...binRow, snapshot: JSON.stringify(snapshot) }]);

  await store.restoreTrash(binRow.id as string);
  assert.deepEqual(await store.getProject(project.id), project, "the project is back, minus only what no longer exists");
  assert.equal((await store.listBoards(project.id)).length, 1, "with its board");
  assert.deepEqual(await store.listTrash(), []);
  assert.ok(!(await store.rawTables()).includes("flows"), "restoring must not bring the retired table back");
});

test("bin: a binned mind-map cannot come back — it says why and stays in the bin to be purged", async () => {
  const store = await freshStore();
  await store.rawWrite("trash", [{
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
  assert.deepEqual((await store.listTrash()).map((t) => t.id), ["trash_old_flow"], "still listed");
  await store.purgeTrash("trash_old_flow");
  assert.deepEqual(await store.listTrash(), [], "and it can be cleared");
});

// ── a database file from before the removal ──────────────────────────────────

test("upgrade: a database that still has the retired table and columns opens and works", async () => {
  const dir = mkdtempSync(join(tmpdir(), "phd-trash-test-"));
  try {
    const file = join(dir, "old.db");
    // Build the file the way an older version left it: today's schema PLUS what was since retired.
    const old = new DatabaseSync(file);
    old.exec(SQLITE_SCHEMA);
    for (const sql of SQLITE_MIGRATIONS) { try { old.exec(sql); } catch { /* already in the DDL */ } }
    old.exec(`
      ALTER TABLE projects ADD COLUMN dep_flow_id TEXT;
      ALTER TABLE projects ADD COLUMN structure_json TEXT;
      CREATE TABLE flows (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'mindmap', scene TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_flows_project ON flows(project_id);
    `);
    old.prepare("INSERT INTO projects (id,ref,name,slug,dep_flow_id,structure_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("proj_old", "proj1", "Old One", "old-one", "flow_old_1", JSON.stringify({ summary: "", groups: [] }), "2026-01-05T10:00:00.000Z", "2026-01-05T10:00:00.000Z");
    const loose = oldFlowRow(null);   // a mind-map that belonged to no project
    old.prepare("INSERT INTO flows (id,project_id,title,kind,scene,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(loose.id as string, null, loose.title as string, loose.kind as string, loose.scene as string, loose.created_at as string, loose.updated_at as string);
    old.close();

    const store = await freshStore(file);
    const project = await store.getProject("proj_old");
    assert.equal(project?.name, "Old One", "old rows read fine with the extra columns ignored");
    assert.ok(!("depFlowId" in project!) && !("structure" in project!), "and the retired fields are not surfaced");
    assert.ok(!(await store.rawTables()).includes("flows"), "the leftover table is not part of the workspace");

    // The bin on an OLD file snapshots the retired columns too (it is `SELECT *`) — a round trip
    // there must put them back where they still exist, not trip over them.
    await store.deleteProject("proj_old");
    const binRow = await onlyBinRow(store);
    assert.ok("dep_flow_id" in (JSON.parse(binRow.snapshot as string) as Record<string, Row[]>).projects[0]);
    await store.restoreTrash(binRow.id as string);
    assert.equal((await store.getProject("proj_old"))?.name, "Old One");
    store.close();

    const check = new DatabaseSync(file);
    const kept = check.prepare("SELECT dep_flow_id FROM projects WHERE id='proj_old'").get() as Row;
    assert.equal(kept.dep_flow_id, "flow_old_1", "a retired column's data survives the round trip");
    assert.equal((check.prepare("SELECT COUNT(*) AS n FROM flows").get() as Row).n, 1, "and the retired table is left alone, never dropped");
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migration: rows read out of an older database land in a new one without the retired columns", async () => {
  const store = await freshStore();
  await store.rawWrite("projects", [{
    id: "proj_moved", ref: "proj7", name: "Moved", slug: "moved", dep_flow_id: "flow_old_1", structure_json: "{}",
    created_at: "2026-01-05T10:00:00.000Z", updated_at: "2026-01-05T10:00:00.000Z",
  }]);
  assert.equal((await store.getProject("proj_moved"))?.name, "Moved");
});

// ── the rules both adapters share ────────────────────────────────────────────

test("replay: parents go in before children, and a retired table is left out", () => {
  const snapshot = { flows: [{}], cards: [{}], projects: [{}], boards: [{}], board_columns: [{}] };
  assert.deepEqual(restorableTables(snapshot), ["projects", "boards", "board_columns", "cards"]);
});

test("replay: a table the order list has never heard of is still restored, last", () => {
  assert.deepEqual(restorableTables({ something_new: [{}], projects: [{}] }), ["projects", "something_new"]);
});

test("replay: only an entry that is NOTHING BUT a removed feature is refused", () => {
  assert.equal(retiredFeatureOf({ flows: [{}] }), "Mind-maps");
  assert.equal(retiredFeatureOf({ projects: [{}], flows: [{}] }), null, "a project that merely had mind-maps restores");
  assert.equal(retiredFeatureOf({}), null, "an empty snapshot is not a removed feature");
});

test("replay: a column the live table lacks is dropped; an unknown table's row passes through whole", () => {
  const row = { id: "1", name: "n", dep_flow_id: "f" };
  assert.deepEqual(liveColumns(row, new Set(["id", "name", "slug"])), ["id", "name"]);
  // An empty set means "could not tell", so the INSERT reports the real problem itself.
  assert.deepEqual(liveColumns(row, new Set()), ["id", "name", "dep_flow_id"]);
});
