import "server-only";
import { SQLITE_SCHEMA } from "./store/schema";
import { SqliteStore } from "./store/sqlite";
import { SqlStore } from "./store/sqlStore";
import { createBackup } from "./backup";
import { loadConfig, saveConfig, type DbConfig, type PhdConfig } from "./config";
import { resetStores } from "./store";
import type { Row } from "./store/rowMap";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

/**
 * Move the whole workspace from one DATABASE BACKEND to another — SQLite → MariaDB/MySQL/Postgres,
 * or back again — without losing a row.
 *
 * >>> WHY this has to exist: a backup is a COPY OF THE DATA FOLDER (lib/backup.ts). That is a
 * complete snapshot only while the database IS a file in that folder. Restore it into an install
 * configured for MariaDB and the app reads MariaDB — which is empty — while `phd.db` sits in the
 * folder, unread, and the restore reports success. Switching backends is therefore a MIGRATION, not
 * a restore, and it needs to move rows, not files.
 *
 * >>> WHY it doesn't go on the DataStore seam: DataStore is deliberately DOMAIN-shaped so a
 * document backend could implement it (see store/types.ts). "Give me every raw row of table X" is
 * an SQL-family capability, so it lives here, as its own interface, and a store that can't do it
 * is refused by name rather than half-migrated.
 *
 * >>> OBJECTS (uploads, images, feature docs) are NOT touched. Only the `fs` backend is
 * implemented, and it is a folder in the data dir — it survives a backend switch untouched, and
 * moving it is what `relocate` is for.
 */

/** The SQL-family capability a migration needs. Neither adapter exposes this on DataStore. */
export interface SqlSnapshot {
  readonly backend: string;
  rawTables(): Promise<string[]>;
  rawRead(table: string, offset: number, limit: number): Promise<Row[]>;
  rawWrite(table: string, rows: Row[]): Promise<void>;
  rawCount(table: string): Promise<number>;
}

const hasSnapshot = (s: unknown): s is SqlSnapshot =>
  !!s && typeof (s as SqlSnapshot).rawRead === "function" && typeof (s as SqlSnapshot).rawWrite === "function";

/**
 * Every table, in CREATE order.
 *
 * >>> Read from the schema itself so a new table is included the day it is added — a hand-kept list
 * would silently leave one behind, and "the migration ran fine, my notes are gone" is the worst
 * possible failure. CREATE order is also parent-before-child order, which is what the foreign keys
 * need on the way in.
 */
export function migrationTables(): string[] {
  const out: string[] = [];
  for (const m of SQLITE_SCHEMA.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/gi)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export interface TableResult { table: string; read: number; written: number; ok: boolean }
export interface MigrationResult {
  ok: boolean;
  message: string;
  from: string;
  to: string;
  tables: TableResult[];
  totalRows: number;
  safetyBackup?: string;
  /** Set when the migration was refused before touching anything. */
  refused?: string;
}

const CHUNK = 500;

/** Build a store for an arbitrary db config WITHOUT disturbing the live one. */
async function openStore(cfg: DbConfig, dataDir: string): Promise<SqlSnapshot> {
  if (cfg.backend === "sqlite") {
    const rel = cfg.path || "phd.db";
    const file = path.isAbsolute(rel) ? rel : path.join(dataDir, rel);
    const s = new SqliteStore(file);
    await s.init();
    if (!hasSnapshot(s)) throw new Error("the SQLite store cannot be snapshotted");
    return s;
  }
  if (cfg.backend === "mariadb" || cfg.backend === "mysql" || cfg.backend === "postgres") {
    const s = new SqlStore(cfg);
    await s.init();
    if (!hasSnapshot(s)) throw new Error(`the ${cfg.backend} store cannot be snapshotted`);
    return s;
  }
  throw new Error(`${cfg.backend} cannot be migrated — only sqlite, mariadb/mysql and postgres are supported`);
}

/**
 * What a BRAND-NEW database looks like: the rows `init()` seeds by itself (default abbreviations,
 * id counters). Measured, never listed — a new seed stays accounted for without anyone remembering.
 */
async function freshBaseline(tables: string[]): Promise<Record<string, number>> {
  const dir = await mkdtemp(path.join(tmpdir(), "phd-baseline-"));
  try {
    const s = new SqliteStore(path.join(dir, "baseline.db"));
    await s.init();
    const out: Record<string, number> = {};
    for (const t of tables) out[t] = await (s as unknown as SqlSnapshot).rawCount(t).catch(() => 0);
    return out;
  } catch { return {}; }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/**
 * Copy every row from the CURRENT database backend into `target`, then — only if every table
 * verified — switch the app over to it.
 *
 * Nothing is destroyed: the old database is left exactly as it was, so a failed or unhappy
 * migration is undone by pointing the config back at it.
 */
export async function migrateDatabase(
  target: DbConfig,
  opts: { confirm?: string; allowNonEmpty?: boolean } = {},
): Promise<MigrationResult> {
  const cfg: PhdConfig = loadConfig();
  const dataDir = path.isAbsolute(cfg.dataDir) ? cfg.dataDir : path.join(process.cwd(), cfg.dataDir);
  const base: MigrationResult = { ok: false, message: "", from: cfg.db.backend, to: target.backend, tables: [], totalRows: 0 };

  // >>> RESTRICTION: this rewrites where every row in the workspace lives. Typed confirmation,
  // like every other irreversible action in this app.
  if (opts.confirm !== "MIGRATE") {
    return { ...base, refused: "confirm", message: 'type MIGRATE to confirm (send { confirm: "MIGRATE" })' };
  }
  if (target.backend === cfg.db.backend && JSON.stringify(target) === JSON.stringify(cfg.db)) {
    return { ...base, refused: "same", message: "That is already the database this workspace uses." };
  }

  let src: SqlSnapshot | null = null;
  let dst: SqlSnapshot | null = null;
  try {
    src = await openStore(cfg.db, dataDir);
    dst = await openStore(target, dataDir);
  } catch (e) {
    return { ...base, refused: "connect", message: `Could not open both databases: ${(e as Error).message}` };
  }

  const tables = migrationTables();

  /*
    >>> REFUSE to migrate into a database that already holds a workspace. Merging two would collide
    on ids and interleave two people's data; saying so is the only honest move.

    "Empty" is measured against a BRAND-NEW database, not against zero: opening any store runs
    init(), which seeds the default abbreviations and the id counters. Counting those as "existing
    data" rejected every genuinely fresh target — which is exactly what the first run of this test
    did. Comparing to a throwaway fresh database also means a future seed can never re-break it.
  */
  if (!opts.allowNonEmpty) {
    const fresh = await freshBaseline(tables);
    for (const t of tables) {
      const n = await dst.rawCount(t).catch(() => 0);
      if (n > (fresh[t] ?? 0)) {
        return {
          ...base, refused: "not-empty",
          message: `The target database already holds a workspace (${n} row${n === 1 ? "" : "s"} in ${t}). Migrating would mix two of them — empty it first, or re-run with allowNonEmpty if you meant to overwrite.`,
        };
      }
    }
  }

  // A snapshot of where we are now, before anything is written anywhere.
  let safetyBackup: string | undefined;
  try { safetyBackup = (await createBackup(`safety snapshot before migrating to ${target.backend}`)).name; }
  catch { /* an empty or unwritable workspace — the migration itself is still non-destructive */ }

  const results: TableResult[] = [];
  let total = 0;
  try {
    for (const table of tables) {
      let read = 0;
      for (let offset = 0; ; offset += CHUNK) {
        const rows = await src.rawRead(table, offset, CHUNK);
        if (!rows.length) break;
        await dst.rawWrite(table, rows);
        read += rows.length;
        if (rows.length < CHUNK) break;
      }
      // Verify by COUNTING what actually landed, not by trusting the writes.
      const written = await dst.rawCount(table).catch(() => -1);
      const ok = written >= read;
      results.push({ table, read, written, ok });
      total += read;
    }
  } catch (e) {
    return {
      ...base, tables: results, totalRows: total, safetyBackup,
      message: `Migration stopped: ${(e as Error).message}. Nothing was changed on ${cfg.db.backend} — you are still running on it.`,
    };
  }

  const bad = results.filter((r) => !r.ok);
  if (bad.length) {
    return {
      ...base, tables: results, totalRows: total, safetyBackup,
      message: `Row counts don't match for ${bad.map((b) => `${b.table} (${b.read}→${b.written})`).join(", ")}. The switch was NOT made — you are still running on ${cfg.db.backend}.`,
    };
  }

  // Every table verified: now, and only now, point the app at the new database.
  saveConfig({ ...cfg, db: target, setupComplete: true });
  resetStores();
  return {
    ok: true, from: cfg.db.backend, to: target.backend, tables: results, totalRows: total, safetyBackup,
    message: `Moved ${total.toLocaleString()} rows across ${results.length} tables from ${cfg.db.backend} to ${target.backend}. Your old ${cfg.db.backend} database was left untouched.`,
  };
}
