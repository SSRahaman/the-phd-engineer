import "server-only";
import os from "node:os";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { TABLES, assertTable } from "../rows";
import { ROW_INDEXES, jsonName } from "../sqlShared";

/**
 * The PostgreSQL database behind `PHD_DB_BACKEND=postgres` — the option for a dashboard on a machine
 * of your own when more than one process must write, when the database should live on another
 * machine, or when you want SQL tools (psql, pgAdmin). SQLite stays the default (ADR-018,
 * docs/designs/local-data.md §2.3).
 *
 * >>> WHY `pg` (the owner's yes of 19 Dec 2026, "Add pg"): the one PostgreSQL client that is
 * plain JavaScript (no native build), MIT, 14 packages. It is loaded with `import()` only when
 * this backend is chosen, so no other deployment pays for it.
 *
 * >>> Layout, the same as the SQLite file's so a workspace moves between them row for row
 * (`sqlShared.ts`): in ONE schema (`PHD_PG_SCHEMA`, default `phd`), `r_<table>(id, data jsonb)`
 * per row table, `docs(coll, id, data jsonb, expire_at)` for every keyed document, `meta` for the
 * schema number. Every key column is `COLLATE "C"`: byte order on UTF-8 is the code-point order the
 * contract asks for, whatever locale the cluster was created with.
 *
 * >>> RULE: ONE Node process uses the schema. Like SQLite, this driver has no `watch()`, so the
 * live feed is the in-process one (`lib/live.ts`). `LISTEN/NOTIFY` is how a second process would
 * be added (local-data.md §2.4); it is not built.
 *
 * >>> RESTRICTION: the connection URL is read at its point of use (`pgTarget()` in store/index.ts)
 * and is never logged, never put in an error and never returned to a browser — it may hold a
 * password. On the Mac mini it holds none: the app reaches the server over a Unix socket and
 * PostgreSQL knows it by its system user (peer authentication).
 *
 * >>> RULE: every value is a statement parameter. The only text built into a statement is the
 * schema (checked by `schemaName`), a table name (checked by `assertTable`) and a column or field
 * name (checked by `jsonName` / `fieldKey`).
 */

/** The schema this build writes. A schema with a higher number is refused, never "upgraded down". */
export const SCHEMA_VERSION = 1;
export const DEFAULT_PG_SCHEMA = "phd";
const SCHEMA_RE = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * A schema name, checked and quoted for a statement.
 * >>> WHY so narrow: it is written into every statement, so it is the one name a hostile setting
 * could use to change one. Lower case only, because PostgreSQL folds unquoted names to lower case
 * and `psql -n phd` must find the schema the app made.
 */
export function schemaName(name: string): string {
  if (typeof name !== "string" || !SCHEMA_RE.test(name)) {
    throw new Error(`PHD_PG_SCHEMA="${String(name).slice(0, 60)}" is not a schema name this dashboard accepts (a lower-case letter, then up to 40 lower-case letters, digits or _)`);
  }
  return `"${name}"`;
}

/** A field or column name as a JSON key literal for `data->'name'`. Checked first: it is written into the statement. */
export const fieldKey = (name: string): string => `'${jsonName(name)}'`;

// ── characters PostgreSQL cannot store (local-data.md §4, gap 10) ────────────────────────────────

/*
  >>> WHY: PostgreSQL's text and jsonb hold neither U+0000 nor half of a UTF-16 surrogate pair, and
  JavaScript strings may hold both. Left to the server, the first is refused with a driver error
  nobody can read, and the second is WORSE: the driver encodes a lone surrogate as U+FFFD before it
  leaves the process, so a key would be stored silently changed. SQLite stores both, so a workspace
  that holds one stays on SQLite. Here they are found first and refused in a sentence.
*/

const NUL_MESSAGE = (what: string) => `PostgreSQL cannot store the NUL character (U+0000), and this ${what} holds one. Remove it, or keep this workspace on SQLite, which stores it.`;
const SURROGATE_MESSAGE = (what: string) => `PostgreSQL cannot store a lone UTF-16 surrogate (U+D800 to U+DFFF, half of an emoji or other character outside the basic plane), and this ${what} holds one. Remove it, or keep this workspace on SQLite, which stores it.`;

/**
 * In a JSON text: a `\u0000` or a `\ud800`–`\udfff` escape — which `JSON.stringify` writes only for
 * NUL and for a LONE surrogate (a whole pair is written as the character itself) — preceded by an
 * EVEN number of backslashes. An odd number means the backslash was itself escaped: `\\u0000` is the
 * six characters someone typed, and that text stores fine.
 */
const BAD_ESCAPE = /(?<!\\)(?:\\\\)*\\u(0000|d[89a-f][0-9a-f]{2})/i;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Why `json` (a JSON text) cannot be stored, or null. */
export function jsonProblem(json: string, what: string): string | null {
  const m = BAD_ESCAPE.exec(json);
  if (!m) return null;
  return m[1] === "0000" ? NUL_MESSAGE(what) : SURROGATE_MESSAGE(what);
}
/** Why the plain text `s` cannot be stored, or null. */
export function textProblem(s: string, what: string): string | null {
  if (s.includes("\u0000")) return NUL_MESSAGE(what);
  if (LONE_SURROGATE.test(s)) return SURROGATE_MESSAGE(what);
  return null;
}
/** Throw the sentence when the JSON text cannot be stored; return it otherwise. */
export function assertPgStorable(json: string, what = "value"): string {
  const problem = jsonProblem(json, what);
  if (problem) throw new Error(problem);
  return json;
}
/** The value as a JSON text PostgreSQL will take. */
export const pgJson = (value: unknown, what = "value"): string => assertPgStorable(JSON.stringify(value), what);
/** A plain text (a key) PostgreSQL will store unchanged. */
export function pgText(s: string, what = "key"): string {
  const problem = textProblem(s, what);
  if (problem) throw new Error(problem);
  return s;
}
/**
 * Can a stored value ever be equal to `v`? Not when `v` holds a character no stored value can hold.
 * >>> WHY: a lookup by a value someone typed (an email at sign-in) must answer "not found", the
 * way every other backend does — not fail on the server's refusal of the character.
 */
export const matchable = (v: unknown): boolean => typeof v !== "string" || textProblem(v, "value") === null;

// ── the handle ───────────────────────────────────────────────────────────────────────────────────

export type SqlParam = string | number | boolean | null | string[];

/** The few calls the drivers make, on the pool or on one transaction's connection. */
export interface Sql {
  all<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  get<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined>;
  /** Run a statement that changes rows. Resolves how many it changed. */
  run(sql: string, ...params: SqlParam[]): Promise<number>;
}

/**
 * An error as it may be shown: a failure to reach the server loses the address it names.
 * >>> WHY: Node writes the host and port, or the socket's path, into a connection error ("connect
 * ECONNREFUSED 10.0.0.5:5432"), and the self-check shows errors in Settings. The address is part of
 * a secret (PHD_DATABASE_URL); the system error's code says enough.
 */
export function reachable(err: unknown): unknown {
  // A name with two addresses ("localhost" is 127.0.0.1 and ::1) fails with one error that holds both, and its own text is empty.
  const first = err instanceof AggregateError ? err.errors[0] : err, code = (first as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^E[A-Z0-9]+$/.test(code) && (first as { syscall?: unknown }).syscall !== undefined) {
    return new Error(`the PostgreSQL server did not answer (${code}). Check that it is running and that PHD_DATABASE_URL points at it.`);
  }
  return err;
}

class On implements Sql {
  private readonly c: Pool | PoolClient;
  constructor(c: Pool | PoolClient) { this.c = c; }
  private async q<T extends QueryResultRow>(sql: string, params: SqlParam[]) {
    try { return await this.c.query<T>(sql, params); } catch (err) { throw reachable(err); }
  }
  async all<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> { return (await this.q<T>(sql, params)).rows; }
  async get<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined> { return (await this.q<T>(sql, params)).rows[0]; }
  async run(sql: string, ...params: SqlParam[]): Promise<number> { return (await this.q(sql, params)).rowCount ?? 0; }
}

/** How PostgreSQL says that it ended a transaction because two waited for each other. */
const DEADLOCK = "40P01";

export class PgDb implements Sql {
  /** The schema, quoted: the prefix of every table name. */
  readonly s: string;
  private readonly on: On;
  private open = true;

  readonly pool: Pool;
  readonly schema: string;
  constructor(pool: Pool, schema: string) {
    this.pool = pool;
    this.schema = schema;
    this.s = schemaName(schema);
    this.on = new On(pool);
  }

  /** The SQL name of a row table. The name is checked, then quoted. */
  table(t: string): string { assertTable(t); return `${this.s}."r_${t}"`; }
  get docs(): string { return `${this.s}.docs`; }
  get meta(): string { return `${this.s}.meta`; }

  all<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> { return this.on.all<T>(sql, ...params); }
  get<T extends QueryResultRow = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined> { return this.on.get<T>(sql, ...params); }
  run(sql: string, ...params: SqlParam[]): Promise<number> { return this.on.run(sql, ...params); }

  /**
   * Run `fn` as ONE transaction on one connection: everything it wrote is kept, or nothing is.
   * >>> Unlike SQLite's, this one does not shut the rest of the process out: other connections of
   * the pool go on. What must be atomic AGAINST them is a single statement (an upsert, an
   * `INSERT … ON CONFLICT DO NOTHING`) or takes a row lock; the transaction is what makes a batch
   * all or nothing.
   * >>> WHY `fn` can run again: a file that is replaced writes its folder and then the file, and the deletion of that folder
   * takes them the other way round. When each waits for the other, PostgreSQL ends one of the two, and nothing of it is stored.
   */
  async tx<T>(fn: (q: Sql) => Promise<T>): Promise<T> {
    for (let left = 5; ; left--) {
      try { return await this.once(fn); }
      catch (err) { if (left === 1 || (err as { code?: string })?.code !== DEADLOCK) throw err; }
    }
  }
  private async once<T>(fn: (q: Sql) => Promise<T>): Promise<T> {
    const client = await this.pool.connect().catch((err) => { throw reachable(err); });
    let broken = false;
    try {
      await client.query("BEGIN");
      const out = await fn(new On(client));
      await client.query("COMMIT");
      return out;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { broken = true; /* the failure that matters is `err` */ }
      throw err;
    } finally {
      client.release(broken);
    }
  }

  async close(): Promise<void> {
    if (!this.open) return;
    this.open = false;
    await this.pool.end();
  }
}

// ── schema and migrations (local-data.md §5.2) ───────────────────────────────────────────────────

/** Create a row table and its indexes. Safe to run on every start. */
export async function createRowTable(q: Sql, db: PgDb, table: string): Promise<void> {
  const name = db.table(table);
  await q.run(`CREATE TABLE IF NOT EXISTS ${name} (id text COLLATE "C" PRIMARY KEY, data jsonb NOT NULL)`);
  for (const column of ROW_INDEXES[table] ?? []) {
    // >>> The expression must be spelled exactly as `find` spells it, or the planner will not use it.
    await q.run(`CREATE INDEX IF NOT EXISTS "ix_${table}_${jsonName(column)}" ON ${name} ((data->${fieldKey(column)}))`);
  }
}

/** One step from version `n - 1` to `n`, run inside the schema transaction. */
export type Migration = (q: Sql, db: PgDb) => Promise<void>;
/**
 * The steps from one schema number to the next: `MIGRATIONS[n]` takes a schema from n - 1 to n.
 * >>> Version 1 is the layout `ensureSchema` creates, so there is nothing here yet. Adding a table
 * to TABLES or an index to ROW_INDEXES needs no step: `IF NOT EXISTS` adds it on the next start.
 * RULE: a step is never edited once released; a change is a new number.
 */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

/** The advisory lock key that keeps two processes from creating or migrating one schema at once. */
const lockKey = (schema: string) => `phd-schema:${schema}`;

/**
 * Make the schema ready, in ONE transaction under an advisory lock: refuse what this build must
 * not write to, create what is missing, run the migrations from the stored number up to this
 * build's, then record the new number. Anything that fails leaves the database as it was.
 */
export async function ensureSchema(db: PgDb, opts: { version?: number; migrations?: Readonly<Record<number, Migration>> } = {}): Promise<void> {
  const version = opts.version ?? SCHEMA_VERSION;
  const migrations = opts.migrations ?? MIGRATIONS;
  await db.tx(async (q) => {
    await q.get("SELECT pg_advisory_xact_lock(hashtext($1))", lockKey(db.schema));
    // >>> Refusals first, before anything changes.
    const enc = await q.get<{ server_encoding: string }>("SHOW server_encoding");
    if (enc?.server_encoding !== "UTF8") {
      throw new Error(`the PostgreSQL database uses the ${enc?.server_encoding ?? "unknown"} encoding; this dashboard stores text as UTF-8. Create the database with ENCODING 'UTF8' (createdb -E UTF8).`);
    }
    const hasMeta = (await q.get<{ t: string | null }>("SELECT to_regclass($1)::text AS t", `${db.s}.meta`))?.t != null;
    let found = 0;
    if (hasMeta) {
      found = Number((await q.get<{ value: string }>(`SELECT value FROM ${db.meta} WHERE key = 'schema'`))?.value ?? 0);
      if (found > version) {
        throw new Error(`the PostgreSQL schema "${db.schema}" was written by a newer version of the dashboard (schema ${found}; this build knows ${version}). It was left untouched. Update the dashboard to open it.`);
      }
    } else {
      // A schema that holds tables but not ours is someone else's: writing into it could not be undone.
      const n = Number((await q.get<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = $1", db.schema))?.n ?? 0);
      if (n > 0) {
        throw new Error(`the PostgreSQL schema "${db.schema}" already holds ${n} table(s) that are not this dashboard's. It was left untouched. Choose another schema with PHD_PG_SCHEMA (the default is ${DEFAULT_PG_SCHEMA}).`);
      }
    }
    await q.run(`CREATE SCHEMA IF NOT EXISTS ${db.s}`);
    await q.run(`CREATE TABLE IF NOT EXISTS ${db.meta} (key text COLLATE "C" PRIMARY KEY, value text NOT NULL)`);
    for (const table of TABLES) await createRowTable(q, db, table);
    await q.run(`CREATE TABLE IF NOT EXISTS ${db.docs} (coll text COLLATE "C" NOT NULL, id text COLLATE "C" NOT NULL, data jsonb NOT NULL, expire_at timestamptz, PRIMARY KEY (coll, id))`);
    await q.run(`CREATE INDEX IF NOT EXISTS ix_docs_expire ON ${db.docs} (expire_at) WHERE expire_at IS NOT NULL`);
    if (!hasMeta) {
      // A new schema is created at this build's layout: there is nothing to migrate.
      await q.run(`INSERT INTO ${db.meta} (key, value) VALUES ('schema', $1)`, String(version));
      return;
    }
    for (let n = found + 1; n <= version; n++) {
      const step = migrations[n];
      if (step) await step(q, db);
    }
    if (found < version) await q.run(`UPDATE ${db.meta} SET value = $1 WHERE key = 'schema'`, String(version));
  });
}

// ── opening, and one handle per database and schema per process ──────────────────────────────────

/** What a dashboard calls itself on the server. A restore looks for this name to see whether one is running (lib/backup/target.ts). */
export const dashboardName = (schema: string): string => `phd-engineer ${schema}`;

/**
 * Open a pool on `url`, for the tables in `schema`. Nothing is made there: `openPg` does that. A restore looks first.
 * >>> `allowExitOnIdle`: a process with nothing left to do (a script, a test) may end while
 * connections sit idle; the server never runs out of things to do.
 * >>> `min: 1`: one connection stays open while nobody uses the dashboard. It is how a restore sees that one is
 * running. The keep-alive is for a server on another computer: a line that broke while idle is found and dropped.
 * >>> The `error` listener is not optional: a connection that drops while idle (the server
 * restarted) is reported on the pool, and an unheard `error` event ends the Node process.
 */
export async function connectPg(url: string, schema: string, name = dashboardName(schema)): Promise<PgDb> {
  if (!url) throw new Error("PHD_DATABASE_URL is not set: PHD_DB_BACKEND=postgres needs the address of the PostgreSQL database (for example postgresql:///phd?host=/opt/phd/run on the Mac mini)");
  schemaName(schema);
  const { default: pg } = await import("pg");
  /*
    >>> RULE: a URL with no user name means "the system user this process runs as" — what psql,
    pg_dump and every other libpq program assume. `pg` takes the name from $USER instead, and the
    Mac's launcher starts the app with an empty environment (bin/phd-start.sh), so without this a
    peer-authenticated socket URL would reach the server with no user at all and be refused.
  */
  if (!pg.defaults.user) {
    try { pg.defaults.user = os.userInfo().username; } catch { /* no account name: the URL must give one */ }
  }
  const pool = new pg.Pool({ connectionString: url, min: 1, max: 10, allowExitOnIdle: true, keepAlive: true, keepAliveInitialDelayMillis: 60_000, application_name: name });
  pool.on("error", (err) => { console.error(`[store] a PostgreSQL connection was lost: ${(reachable(err) as Error).message}`); });
  return new PgDb(pool, schema);
}

/** The same, with `schema` made ready. */
export async function openPg(url: string, schema: string): Promise<PgDb> {
  const db = await connectPg(url, schema);
  try {
    await ensureSchema(db);
  } catch (err) {
    await db.close().catch(() => {});
    throw err;
  }
  return db;
}

/*
  One pool per database and schema per process, shared by the row driver and the document store.
  >>> WHY on globalThis: the same reason as the stores (store/index.ts) — the request proxy and the
  route handlers can be compiled into separate module graphs inside one process, and each would
  otherwise open its own pool and run the schema check again.
  >>> The key holds the URL so two databases never share a pool; it lives only in this map.
*/
interface Shared { ready: Promise<PgDb>; db: PgDb | null }
const g = globalThis as unknown as { __phdPg?: Map<string, Shared> };

export function sharedPg(target: { url: string; schema: string }): Promise<PgDb> {
  const all = (g.__phdPg ??= new Map());
  const key = `${target.schema}\n${target.url}`;
  let entry = all.get(key);
  if (!entry) {
    const created: Shared = { ready: openPg(target.url, target.schema), db: null };
    created.ready.then((db) => { created.db = db; }, () => { if (all.get(key) === created) all.delete(key); });
    all.set(key, created);
    entry = created;
  }
  return entry.ready;
}

/** Close every shared pool. The next `sharedPg()` opens a new one. */
export function closeSharedPg(): void {
  for (const entry of g.__phdPg?.values() ?? []) {
    void entry.ready.then((db) => db.close(), () => {}).catch(() => {});
  }
  g.__phdPg = undefined;
}
