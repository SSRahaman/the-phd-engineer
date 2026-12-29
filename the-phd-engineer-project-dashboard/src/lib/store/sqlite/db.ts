import "server-only";
import fs from "node:fs";
import path from "node:path";
import { TABLES, assertTable } from "../rows";
import { ROW_INDEXES, colExpr } from "../sqlShared";

/**
 * The SQLite file behind `PHD_DB_BACKEND=sqlite` — the database for a dashboard that runs on a
 * machine of your own (a Mac mini) with no cloud database at all.
 *
 * >>> WHY SQLite, and WHY Node's own `node:sqlite`: it adds no package and no service. There is
 * no database password, so there is no secret to keep. A backup is one file. Its text order
 * (BINARY on UTF-8) is the code-point order the row contract asks for. The comparison with the
 * alternatives is in docs/designs/local-data.md, section 2.
 *
 * >>> RULE: ONE Node process uses the file. This driver has no `watch()`, so the live feed is the
 * in-process one (`lib/live.ts`); a second process would not see the first one's changes.
 *
 * >>> RESTRICTION: a backup is NEVER a copy of this file while the app runs. In WAL mode the
 * newest rows are in the `-wal` file beside it, and a copy of the main file alone can miss all of
 * them. Stop the app first, or use SQLite's own online backup (`VACUUM INTO`).
 *
 * >>> Layout: `r_<table>(id, data)` holds one row per line, `data` being the row as JSON text.
 * A filter is `json_extract(data,'$.column')`, and the columns that are filtered on every page
 * have an expression index (ROW_INDEXES). `docs(coll, id, data, expire_at)` holds every keyed
 * document. `meta` holds the schema number.
 */

export type SqlValue = string | number | bigint | null;

/* `node:sqlite` is newer than this project's Node typings; the calls used here are typed by hand. */
interface NodeStatement {
  run(...params: SqlValue[]): { changes: number | bigint };
  get(...params: SqlValue[]): Record<string, unknown> | undefined;
  all(...params: SqlValue[]): Record<string, unknown>[];
}
interface NodeDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeStatement;
  close(): void;
}

/** The schema this build writes. A file with a higher number is refused, never "upgraded down". */
export const SCHEMA_VERSION = 1;
export const DEFAULT_SQLITE_FILE = "phd-store.sqlite";

/** Most prepared statements kept per connection. The app has a few dozen statement shapes. */
const MAX_STATEMENTS = 256;

export class SqliteDb {
  private readonly statements = new Map<string, NodeStatement>();
  private inTx = false;
  private open = true;

  private readonly db: NodeDatabase;
  readonly file: string;
  constructor(db: NodeDatabase, file: string) { this.db = db; this.file = file; }

  private statement(sql: string): NodeStatement {
    let s = this.statements.get(sql);
    if (!s) {
      if (this.statements.size >= MAX_STATEMENTS) this.statements.delete(this.statements.keys().next().value as string);
      s = this.db.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  exec(sql: string): void { this.db.exec(sql); }
  /** Run a statement that changes rows. Resolves how many it changed. */
  run(sql: string, ...params: SqlValue[]): number { return Number(this.statement(sql).run(...params).changes); }
  get<T = Record<string, unknown>>(sql: string, ...params: SqlValue[]): T | undefined { return this.statement(sql).get(...params) as T | undefined; }
  all<T = Record<string, unknown>>(sql: string, ...params: SqlValue[]): T[] { return this.statement(sql).all(...params) as T[]; }

  /**
   * Run `fn` as ONE transaction: everything it wrote is kept, or nothing is.
   * >>> WHY `BEGIN IMMEDIATE`: it takes the write lock at the start. A plain BEGIN takes it at the
   * first write, and a second program holding the file (a backup) could then make this one fail
   * halfway through instead of making it wait.
   * >>> `fn` is synchronous on purpose: nothing else in this process can run between its statements.
   */
  tx<T>(fn: () => T): T {
    if (this.inTx) return fn();          // already inside one: the outer transaction decides
    this.db.exec("BEGIN IMMEDIATE");
    this.inTx = true;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* the failure that matters is `err` */ }
      throw err;
    } finally {
      this.inTx = false;
    }
  }

  hasTable(name: string): boolean {
    return this.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", name) !== undefined;
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.statements.clear();
    this.db.close();
  }
}

/** The SQL name of a row table. The name is checked, then quoted. */
export function rowTableName(table: string): string {
  assertTable(table);
  return `"r_${table}"`;
}

/** Create a row table and its indexes. Safe to run on every start. */
export function createRowTable(db: SqliteDb, table: string): void {
  const name = rowTableName(table);
  db.exec(`CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT`);
  for (const column of ROW_INDEXES[table] ?? []) {
    db.exec(`CREATE INDEX IF NOT EXISTS "ix_${table}_${column}" ON ${name} (${colExpr(column)})`);
  }
}

/**
 * Refuse a file this build must not write to. Runs BEFORE anything changes the file.
 * - The dashboard's first life kept its data in a SQL file with a `projects` table. Its columns are
 *   not this layout; writing to it would mix the two beyond repair.
 * - A file from a newer build may hold things this one would silently lose.
 */
function refuseForeignFile(db: SqliteDb, file: string): void {
  const hasMeta = db.hasTable("meta");
  if (!hasMeta && db.hasTable("projects")) {
    throw new Error(`'${file}' is a workspace file from the dashboard's old local version (it has a "projects" table and no "meta" table). It was left untouched. Choose another file with PHD_SQLITE_FILE; the default name is ${DEFAULT_SQLITE_FILE}.`);
  }
  if (hasMeta) {
    const row = db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema'");
    const found = Number(row?.value ?? 0);
    if (found > SCHEMA_VERSION) {
      throw new Error(`'${file}' was written by a newer version of the dashboard (schema ${found}; this build knows ${SCHEMA_VERSION}). It was left untouched. Update the dashboard to open it.`);
    }
  }
}

function ensureSchema(db: SqliteDb): void {
  db.tx(() => {
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
    db.run("INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO NOTHING", String(SCHEMA_VERSION));
    for (const table of TABLES) createRowTable(db, table);
    db.exec("CREATE TABLE IF NOT EXISTS docs (coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, expire_at TEXT, PRIMARY KEY (coll, id)) STRICT");
    db.exec("CREATE INDEX IF NOT EXISTS ix_docs_expire ON docs (expire_at) WHERE expire_at IS NOT NULL");
  });
}

/**
 * Open (and on first use create) a store file. `:memory:` is a database that lives only as long
 * as the handle — for tests.
 *
 * >>> Durability, spelled out: `synchronous=FULL` waits for the disk on every commit. On macOS a
 * plain fsync does not empty the drive's own cache, so `fullfsync` and `checkpoint_fullfsync` ask
 * for the real thing (F_FULLFSYNC). On other systems the two settings change nothing.
 * >>> File modes: the workspace holds sign-in records and token hashes. The folder is created for
 * its owner only (0700) and the file is set to 0600; SQLite gives `-wal` and `-shm` the same mode.
 */
export async function openSqlite(file: string): Promise<SqliteDb> {
  const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (file: string) => NodeDatabase };
  const memory = file === ":memory:";
  if (!memory) fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new SqliteDb(new DatabaseSync(file), file);
  try {
    refuseForeignFile(db, file);
    if (!memory) {
      fs.chmodSync(file, 0o600);
      db.exec("PRAGMA journal_mode = WAL");
    }
    db.exec("PRAGMA synchronous = FULL");
    db.exec("PRAGMA fullfsync = ON");
    db.exec("PRAGMA checkpoint_fullfsync = ON");
    db.exec("PRAGMA busy_timeout = 5000");
    ensureSchema(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/*
  One handle per file per process, shared by the row driver and the document store.
  >>> WHY on globalThis: the same reason as the stores themselves (store/index.ts) — the request
  proxy and the route handlers can be compiled into separate module graphs inside one process, and
  two handles on one file would each hold their own statement cache and their own idea of a
  transaction.
*/
interface Shared { ready: Promise<SqliteDb>; db: SqliteDb | null }
const g = globalThis as unknown as { __phdSqlite?: Map<string, Shared> };

export function sharedSqlite(file: string): Promise<SqliteDb> {
  const all = (g.__phdSqlite ??= new Map());
  let entry = all.get(file);
  if (!entry) {
    const created: Shared = { ready: openSqlite(file), db: null };
    created.ready.then((db) => { created.db = db; }, () => { all.delete(file); });
    all.set(file, created);
    entry = created;
  }
  return entry.ready;
}

/** Close every shared handle. The next `sharedSqlite()` opens the file again. */
export function closeSharedSqlite(): void {
  for (const entry of g.__phdSqlite?.values() ?? []) {
    try { entry.db?.close(); } catch { /* best effort */ }
  }
  g.__phdSqlite = undefined;
}
