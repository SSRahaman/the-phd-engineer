import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The one-time import from the local-era workspace (a SQLite file + a folder of files).

  >>> WHY: this runs once, on the only copy of someone's real history. It must carry rows across
  with their ids, turn old tasks and issues into cards, list pasted files under Files, leave
  credentials behind — and be safe to run a second time after an interruption.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-import-"));
if (process.env.FIRESTORE_EMULATOR_HOST) {
  process.env.PHD_DB_BACKEND = "firestore";
  process.env.PHD_GCP_PROJECT = "demo-phd";
  process.env.PHD_FIRESTORE_PREFIX = `imp${Date.now().toString(36)}`;
  delete process.env.PHD_FIRESTORE_DATABASE;
} else {
  process.env.PHD_DB_BACKEND = "memory";
}
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = path.join(dir, "new");
process.env.PHD_SECRET = "test-secret-for-import";
process.env.PHD_MODE = "local";
delete process.env.PHD_GCS_BUCKET;

const { getStore, getObjectStore, resetStores } = await import("../src/lib/store");
const { listFiles } = await import("../src/lib/files");
const { importWorkspace } = await import("../scripts/import-sqlite.mjs");
/* node:sqlite is newer than this project's Node typings; the two calls the fixture needs are typed here. */
interface OldDb { exec(sql: string): void; prepare(sql: string): { run(...args: (string | number | null)[]): unknown }; close(): void }
const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (file: string) => OldDb };
type Raw = { rawCount(table: string): Promise<number> };

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const T = "2025-03-01T10:00:00.000Z";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** A workspace in the ORIGINAL shape: no refs, no card kinds, tasks and issues in their own table. */
function makeOldWorkspace(): { db: string; objects: string } {
  const dbPath = path.join(dir, "phd.db");
  const objects = path.join(dir, "objects");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, root_path TEXT, description TEXT,
      tech_json TEXT NOT NULL DEFAULT '[]', tree_json TEXT, features_json TEXT NOT NULL DEFAULT '[]', structure_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE flows (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, data TEXT);
    CREATE TABLE boards (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE board_columns (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, title TEXT NOT NULL, position INTEGER NOT NULL, color TEXT);
    CREATE TABLE cards (id TEXT PRIMARY KEY, column_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT, tags TEXT NOT NULL DEFAULT '[]', position INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE project_items (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, body TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE project_memory (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, content TEXT NOT NULL, author TEXT, created_at TEXT NOT NULL);
    CREATE TABLE project_log (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE api_keys (id TEXT PRIMARY KEY, name TEXT, key_hash TEXT, created_at TEXT);
    CREATE TABLE forge_credentials (id TEXT PRIMARY KEY, host TEXT, secret TEXT);
  `);
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);
  run("INSERT INTO projects VALUES (?,?,?,?,?,?,?,?,?,?,?)", "p1", "Ledger", "ledger", "/home/me/ledger", "Double-entry books", '["rust"]', JSON.stringify({ name: "ledger", children: [] }), "[]", '{"old":"mind map"}', T, T);
  run("INSERT INTO flows VALUES (?,?,?,?)", "f1", "p1", "Map", "{}");
  run("INSERT INTO boards VALUES (?,?,?,?,?)", "b1", "p1", "Ledger board", T, T);
  ["To do", "Working on it", "Testing", "UAT", "Done"].forEach((title, i) => run("INSERT INTO board_columns VALUES (?,?,?,?,?)", `c${i}`, "b1", title, i, null));
  run("INSERT INTO cards VALUES (?,?,?,?,?,?,?,?)", "k1", "c1", "Add trial balance", `<p>See <img src="/api/uploads/V1StGXR8_Z5jdHi6B.png"></p>`, '["reports"]', 0, T, T);
  run("INSERT INTO project_items VALUES (?,?,?,?,?,?,?,?)", "i1", "p1", "issue", "open", "Rounding is wrong for JPY", "No minor unit.", T, T);
  run("INSERT INTO project_items VALUES (?,?,?,?,?,?,?,?)", "i2", "p1", "task", "closed", "Write the importer", null, T, T);
  run("INSERT INTO project_memory VALUES (?,?,?,?,?)", "m1", "p1", "Amounts are integers in minor units.", "ai", T);
  for (let i = 0; i < 230; i++) run("INSERT INTO project_log VALUES (?,?,?,?,?)", `l${i}`, "p1", "ai", `change ${i}`, new Date(Date.parse(T) + i * 1000).toISOString());
  run("INSERT INTO api_keys VALUES (?,?,?,?)", "a1", "old key", "deadbeef", T);
  run("INSERT INTO forge_credentials VALUES (?,?,?)", "g1", "github.com", "encrypted-with-the-old-secret");
  db.close();
  mkdirSync(path.join(objects, "rich"), { recursive: true });
  mkdirSync(path.join(objects, "index-cache"), { recursive: true });
  writeFileSync(path.join(objects, "rich", "V1StGXR8_Z5jdHi6B.png"), PNG);
  writeFileSync(path.join(objects, "rich", "orphan-Qm3xT7.png"), PNG);
  writeFileSync(path.join(objects, "index-cache", "p1.json"), "{}");
  return { db: dbPath, objects };
}

const old = makeOldWorkspace();

test("a dry run reports what would move and writes nothing", async () => {
  const r = await importWorkspace({ db: old.db, objects: old.objects, dryRun: true });
  assert.equal(r.tables.projects, 1);
  assert.equal(r.tables.project_log, 230);
  assert.equal(r.objects.copied, 2);
  assert.equal(r.cardsFromItems, 2);
  assert.equal((await (await getStore()).listProjects()).length, 0);
  assert.equal((await getObjectStore().list("rich/")).length, 0);
});

test("the import carries the workspace across: same ids, old items become cards, credentials stay behind", async () => {
  const r = await importWorkspace({ db: old.db, objects: old.objects });
  const store = await getStore();

  const projects = await store.listProjects();
  assert.deepEqual(projects.map((p) => [p.id, p.name]), [["p1", "Ledger"]]);
  const full = (await store.getProject("p1"))!;
  assert.equal(full.description, "Double-entry books");
  assert.ok(!("structureJson" in full) && !JSON.stringify(full).includes("mind map"), "a retired column must not come across");

  const board = (await store.getBoard("b1"))!;
  assert.equal(board.columns.length, 5);
  const byTitle = Object.fromEntries(board.cards.map((c) => [c.title, c]));
  assert.equal(byTitle["Add trial balance"].id, "k1");
  assert.match(byTitle["Add trial balance"].ref ?? "", /^card\d+$/, "a card from before refs existed gets one");
  // issue → bug, still open → the first lane; a closed task → the last lane
  assert.equal(byTitle["Rounding is wrong for JPY"].kind, "bug");
  assert.equal(byTitle["Rounding is wrong for JPY"].columnId, "c0");
  assert.equal(byTitle["Write the importer"].kind, "task");
  assert.equal(byTitle["Write the importer"].columnId, "c4");
  assert.equal(r.cardsFromItems, 2);
  assert.equal(new Set(board.cards.map((c) => c.ref)).size, board.cards.length, "every card has its own ref");

  assert.equal((await store.listMemory("p1"))[0].content, "Amounts are integers in minor units.");
  const log = await store.listLog("p1", 500);
  assert.equal(log.length, 230, "more rows than one page of the copy");
  assert.equal(log[0].action, "change 229", "newest first");

  // Files: both pasted images are there; the one a card shows is marked used, under its project.
  assert.equal(r.objects.copied, 2);
  assert.equal(r.objects.skipped, 1, "the index cache is not copied");
  assert.ok((await getObjectStore().get("rich/V1StGXR8_Z5jdHi6B.png"))?.equals(PNG));
  const files = await listFiles({});
  const shot = files.files.find((f) => f.id === "V1StGXR8_Z5jdHi6B.png")!;
  assert.ok(shot, "a pasted file from the old workspace is listed under Files");
  assert.equal(shot.projectId, "p1");
  assert.ok(shot.usedIn.length >= 1);
  const orphan = files.files.find((f) => f.id === "orphan-Qm3xT7.png")!;
  assert.equal(orphan.usedIn.length, 0);

  assert.equal(await (store as unknown as Raw).rawCount("api_keys"), 0, "old API keys must not start working on a hosted dashboard");
  assert.equal(await (store as unknown as Raw).rawCount("forge_credentials"), 0);
  assert.ok(r.skippedTables.some((s: string) => /API keys/.test(s)) && r.skippedTables.some((s: string) => /git credentials/.test(s)) && r.skippedTables.some((s: string) => /flows/.test(s)));
});

test("it refuses to pour a second workspace into this one, and --merge re-runs without duplicating anything", async () => {
  await assert.rejects(() => importWorkspace({ db: old.db, objects: old.objects }), /already has projects/);
  const again = await importWorkspace({ db: old.db, objects: old.objects, merge: true });
  assert.equal(again.objects.copied, 0);
  assert.equal(again.objects.already, 2);
  assert.equal(again.cardsFromItems, 0, "old items are not turned into cards twice");
  const board = (await (await getStore()).getBoard("b1"))!;
  assert.equal(board.cards.length, 3);
  assert.equal((await (await getStore()).listLog("p1", 500)).length, 230);
  await assert.rejects(() => importWorkspace({ db: path.join(dir, "nope.db") }), /No database/);
});
