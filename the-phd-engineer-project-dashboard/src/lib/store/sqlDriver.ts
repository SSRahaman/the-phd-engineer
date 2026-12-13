import "server-only";
import type { Row } from "./rowMap";
import type { DbConfig } from "../config";

/**
 * Thin async query seam over a real SQL server. The `SqlStore` writes portable
 * SQL with `?` placeholders; each driver adapts it to its client (mysql2 uses `?`
 * as-is, pg needs `$1..$n`). Kept tiny on purpose — three methods.
 *
 * >>> WHY dynamic import: `mysql2` / `pg` are only loaded when that backend is
 * actually selected, so the default SQLite install never pulls a DB client into
 * the bundle or pays its startup cost.
 */
export interface SqlDriver {
  all(sql: string, params?: unknown[]): Promise<Row[]>;
  get(sql: string, params?: unknown[]): Promise<Row | undefined>;
  run(sql: string, params?: unknown[]): Promise<void>;
  /** Execute a multi-statement DDL script (schema creation). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const port = (c: DbConfig, def: number) => c.port || def;

/** MariaDB / MySQL via mysql2 (a connection pool). */
export async function makeMysqlDriver(c: DbConfig): Promise<SqlDriver> {
  const mysql = (await import("mysql2/promise")).default;
  const pool = mysql.createPool({
    host: c.host || "127.0.0.1", port: port(c, 3306), user: c.user || "root",
    password: c.password || undefined, database: c.database || "phd_engineer",
    charset: "utf8mb4", multipleStatements: true, connectionLimit: 5, waitForConnections: true,
  });
  return {
    async all(sql, params = []) { const [rows] = await pool.query(sql, params); return rows as Row[]; },
    async get(sql, params = []) { const [rows] = await pool.query(sql, params); return (rows as Row[])[0]; },
    async run(sql, params = []) { await pool.query(sql, params); },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

/** PostgreSQL via pg. Converts `?` placeholders → `$1..$n`. */
export async function makePgDriver(c: DbConfig): Promise<SqlDriver> {
  const { Pool } = await import("pg");
  const pool = new Pool({
    host: c.host || "127.0.0.1", port: port(c, 5432), user: c.user || "postgres",
    password: c.password || undefined, database: c.database || "phd_engineer", max: 5,
  });
  // `?` → `$1,$2,…` (positional). SqlStore never puts a literal `?` in string data.
  const toPg = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  return {
    async all(sql, params = []) { const r = await pool.query(toPg(sql), params); return r.rows as Row[]; },
    async get(sql, params = []) { const r = await pool.query(toPg(sql), params); return (r.rows as Row[])[0]; },
    async run(sql, params = []) { await pool.query(toPg(sql), params); },
    async exec(sql) { await pool.query(sql); }, // pg runs multi-statement strings in one query
    async close() { await pool.end(); },
  };
}
