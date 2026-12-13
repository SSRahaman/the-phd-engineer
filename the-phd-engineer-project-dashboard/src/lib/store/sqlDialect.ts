import { SQLITE_SCHEMA, SQLITE_MIGRATIONS } from "./schema";

/**
 * SQL dialects for the server backends (MariaDB/MySQL, PostgreSQL). One async
 * `SqlStore` (see sqlStore.ts) runs against either through this small seam.
 *
 * The base DDL is authored once for SQLite (schema.ts). PostgreSQL accepts it
 * essentially as-is. MariaDB differs in one structural way: a TEXT/BLOB column
 * can't be a key without a prefix length, so every KEYED string column becomes
 * VARCHAR(191) (safely indexable in utf8mb4); long free-text columns stay TEXT.
 *
 * >>> WHY 191: the historical utf8mb4 index-prefix limit (767 bytes / 4). Every
 * id (nanoid 12), ref, hostname, hash (64), enum, or ISO timestamp fits well
 * under it. Columns that hold real prose (titles, bodies, JSON, tokens) are kept
 * TEXT so nothing is ever truncated.
 */

export interface Dialect {
  readonly name: "mariadb" | "postgres";
  /** DDL to (idempotently) create every table. */
  schema(): string;
  /** ADD COLUMN migrations (run in try/catch — a duplicate is the success signal). */
  migrations(): string[];
  /** Quote an identifier (column/table) so reserved words like `by`/`key`/`text` are legal. */
  qi(name: string): string;
  /** INSERT that silently no-ops on any unique conflict. */
  insertIgnore(table: string, cols: string[]): string;
  /** INSERT ... upsert: on conflict of `conflict`, update `update` columns to the new values. */
  upsert(table: string, cols: string[], conflict: string[], update: string[]): string;
  /** ORDER-BY fragment for case-insensitive name sort (portable). */
  ciOrder(col: string): string;
}

const phs = (n: number) => Array(n).fill("?").join(",");
// MariaDB reserves these; they're column names in our schema, so they must be
// quoted everywhere they appear (in the DDL and every query).
const RESERVED = /\b(by|key|text)\b/g;
const quoteReserved = (sql: string, quote: (s: string) => string) => sql.replace(RESERVED, (m) => quote(m));

/*
  MariaDB cannot index a TEXT column without a prefix length, so keyed columns become VARCHAR(191).
  Everything else STAYS TEXT.

  >>> WHY derived and not hand-listed: the old allowlist named the free-text columns, so every new
  column defaulted to VARCHAR(191) — and columns like `trash.snapshot` (a whole JSON row snapshot)
  or a 2000-character document header were silently truncated or rejected on MariaDB, with SQLite
  showing nothing wrong. Reading the KEYS out of the schema inverts the default to "stays TEXT",
  which is the safe direction: a new column can no longer lose data by omission.
*/
function keyedColumns(): Set<string> {
  const keyed = new Set<string>();
  const sql = [SQLITE_SCHEMA, ...SQLITE_MIGRATIONS].join("\n");
  // `col TEXT ... PRIMARY KEY | UNIQUE | REFERENCES` — an inline constraint on the column itself
  for (const m of sql.matchAll(/^\s*(\w+)\s+TEXT\b([^,\n]*)/gm)) {
    if (/PRIMARY\s+KEY|UNIQUE|REFERENCES/i.test(m[2])) keyed.add(m[1]);
  }
  // table-level `UNIQUE(a, b)` and `CREATE INDEX ... ON t(a, b)`
  for (const m of sql.matchAll(/\bUNIQUE\s*\(([^)]*)\)/gi)) for (const c of m[1].split(",")) keyed.add(c.trim());
  for (const m of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX[\s\S]*?\(([^)]*)\)/gi)) for (const c of m[1].split(",")) keyed.add(c.trim());
  keyed.delete("");
  return keyed;
}
const KEYED = keyedColumns();
const keepText = (col: string) => !KEYED.has(col);

const mqi = (n: string) => "`" + n + "`";       // MariaDB backtick
const pqi = (n: string) => '"' + n + '"';       // Postgres double-quote

/*
  >>> A TEXT column may not take a bare literal DEFAULT on MySQL (it is legal on MariaDB 10.2+, but
  the same dialect serves both). The parenthesised EXPRESSION form is accepted by both, so any
  default surviving on a TEXT column is rewritten into it — otherwise widening a column from
  VARCHAR to TEXT would break table creation on MySQL.
*/
const textDefaults = (sql: string) =>
  sql.replace(/\bTEXT\b([^,\n]*?)\bDEFAULT\s+('(?:[^']|'')*')/g, (_m, mid, lit) => `TEXT${mid}DEFAULT (${lit})`);

/** MariaDB: keyed TEXT → VARCHAR(191); reserved column names → backtick-quoted. */
function toMariadbSchema(): string {
  const typed = SQLITE_SCHEMA.replace(/^(\s*)(\w+)(\s+)TEXT\b/gm, (m, sp, col, gap) =>
    keepText(col) ? m : `${sp}${col}${gap}VARCHAR(191)`);
  return quoteReserved(textDefaults(typed), mqi);
}

export const MARIADB: Dialect = {
  name: "mariadb",
  schema: toMariadbSchema,
  migrations: () => SQLITE_MIGRATIONS.map((s) => quoteReserved(textDefaults(s), mqi)),
  qi: mqi,
  insertIgnore: (t, c) => `INSERT IGNORE INTO ${t} (${c.map(mqi).join(",")}) VALUES (${phs(c.length)})`,
  upsert: (t, c, _conflict, upd) =>
    `INSERT INTO ${t} (${c.map(mqi).join(",")}) VALUES (${phs(c.length)}) ON DUPLICATE KEY UPDATE ${upd.map((u) => `${mqi(u)}=VALUES(${mqi(u)})`).join(",")}`,
  ciOrder: (col) => `LOWER(${col})`,
};

export const POSTGRES: Dialect = {
  name: "postgres",
  schema: () => quoteReserved(SQLITE_SCHEMA, pqi),
  migrations: () => SQLITE_MIGRATIONS.map((s) => quoteReserved(s.replace(/^ALTER TABLE (\w+) ADD COLUMN/i, "ALTER TABLE $1 ADD COLUMN IF NOT EXISTS"), pqi)),
  qi: pqi,
  insertIgnore: (t, c) => `INSERT INTO ${t} (${c.map(pqi).join(",")}) VALUES (${phs(c.length)}) ON CONFLICT DO NOTHING`,
  upsert: (t, c, conflict, upd) =>
    `INSERT INTO ${t} (${c.map(pqi).join(",")}) VALUES (${phs(c.length)}) ON CONFLICT (${conflict.map(pqi).join(",")}) DO UPDATE SET ${upd.map((u) => `${pqi(u)}=EXCLUDED.${pqi(u)}`).join(",")}`,
  ciOrder: (col) => `LOWER(${col})`,
};
