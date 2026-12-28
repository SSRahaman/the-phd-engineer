import { MissingRow, StaleDoc } from "../rows";
import "server-only";
import { assertTable, assertWhere, pickColumns, pkOf, rowMatches, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "../rows";
import { assertRowKey, rowForStorage, uniqueFailed } from "../sqlShared";
import { createRowTable, fieldKey, matchable, pgJson, pgText, type PgDb, type Sql, type SqlParam } from "./pool";

/**
 * The row seam on PostgreSQL — the whole DataStore (`rowStore.ts`) runs on these statements, as it
 * does on SQLite (`sqlite/rows.ts`, the precedent this file follows line for line where it can).
 *
 * What is peculiar to PostgreSQL is dealt with HERE:
 *
 * >>> "HAS NO VALUE". A null filter must match a column that holds null AND a row that never had
 * the column. `data->>'c'` is SQL NULL for both, so `IS NULL` is the whole rule.
 * >>> TYPES. A filter compares jsonb with jsonb (`data->'c' = $1::jsonb`), and jsonb equality is
 * type-strict: the text "1" is not the number 1 — the answer the memory driver gives. It is also
 * the expression the indexes are built on (ROW_INDEXES), so the lookups that run on every page use
 * them.
 * >>> ORDER. Null (or missing), then numbers, then text by code point, ties by key: `compareCells`
 * (rows.ts). PostgreSQL would order jsonb its own way, so ORDER BY spells the contract out: a rank
 * per type, the number, the text `COLLATE "C"` (byte order on UTF-8 = code-point order), the key.
 * >>> "IS ANY OF THESE" goes in as ONE parameter, a JSON list read back with
 * `jsonb_array_elements`: the statement text is the same for 2 values and for 2,000.
 * >>> AN UPDATE keeps an explicit null: `data || patch` (jsonb concatenation) keeps a key set to
 * null, where a JSON merge-patch would delete it. One statement, so no read-then-write race.
 * >>> CHARACTERS. A key or a value holding NUL or a lone surrogate is refused in a sentence
 * (`pool.ts`). As a FILTER value it simply matches nothing: no stored value can hold it.
 *
 * >>> A table outside the built-in list (an old workspace can carry one) is created the first
 * time something is WRITTEN to it, under the schema lock. Reading one that does not exist finds
 * nothing and creates nothing.
 */
export class PgRows implements RowDriver {
  readonly backend = "postgres";
  private ready: Promise<PgDb> | null = null;
  private readonly known = new Set<string>();

  /** `open` resolves the handle; `owns` says whether `close()` should close it. */
  private readonly open: () => Promise<PgDb>;
  private readonly owns: boolean;
  constructor(open: () => Promise<PgDb>, owns = false) { this.open = open; this.owns = owns; }

  private db(): Promise<PgDb> {
    return (this.ready ??= this.open().then(async (db) => {
      const rows = await db.all<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'r\\_%'", db.schema);
      for (const { name } of rows) this.known.add(name.slice(2));
      return db;
    }).catch((err) => { this.ready = null; throw err; }));
  }

  private has(table: string): boolean { assertTable(table); return this.known.has(table); }
  /**
   * The table's name, created first inside the transaction `q` when it is new. It joins `known`
   * only once that transaction has committed (`created`): a rolled-back batch takes its new table
   * with it, and a later read must not go looking for it.
   */
  private async ensure(q: Sql, db: PgDb, table: string, created: Set<string>): Promise<string> {
    if (!this.has(table) && !created.has(table)) {
      // The same lock the schema check takes: two writers creating one table would collide in the catalog.
      await q.get("SELECT pg_advisory_xact_lock(hashtext($1))", `phd-schema:${db.schema}`);
      await createRowTable(q, db, table);
      created.add(table);
    }
    return db.table(table);
  }
  /** Run `fn` in one transaction; the tables it created become known when it commits. */
  private async inTx<T>(db: PgDb, fn: (q: Sql, created: Set<string>) => Promise<T>): Promise<T> {
    const created = new Set<string>();
    const out = await db.tx((q) => fn(q, created));
    for (const t of created) this.known.add(t);
    return out;
  }

  async init() { await this.db(); }
  async ping() { await (await this.db()).get("SELECT 1 AS ok"); }
  close() {
    if (!this.owns) return;
    void this.ready?.then((db) => db.close(), () => {}).catch(() => {});
    this.ready = null;
  }

  async get(table: string, id: string) {
    const db = await this.db();
    if (!this.has(table) || !matchable(String(id))) return null;
    const r = await db.get<{ data: Row }>(`SELECT data FROM ${db.table(table)} WHERE id = $1`, String(id));
    return r ? r.data : null;
  }

  /** The SQL expression for one column of a stored row — spelled as the index is. */
  private static col(column: string): string { return `(data->${fieldKey(column)})`; }

  /** The filter as the end of a statement. `p` takes a value in as a parameter and gives its place, `$1`. */
  private static filter(table: string, where: RowWhere | undefined, p: (v: SqlParam) => string): string {
    const conds: string[] = [];
    for (const [column, want] of Object.entries(where ?? {}) as Array<[string, unknown]>) {
      const expr = PgRows.col(column);
      // The key has a column of its own. It is text, so it is only used when the value asked for is text.
      const keyColumn = column === pkOf(table);
      if (Array.isArray(want)) {
        // Only text and numbers go into the list (a stored row holds no booleans), and only what a
        // stored value could be equal to.
        const list = (want as unknown[]).filter((v) => (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) && matchable(v));
        const any = keyColumn && list.every((v) => typeof v === "string")
          ? `id = ANY(${p(list as string[])}::text[])`
          : `${expr} IN (SELECT jsonb_array_elements(${p(JSON.stringify(list))}::jsonb))`;
        // A null in the list means "or has no value"; IN never matches a missing value, so it is said separately.
        conds.push((want as unknown[]).includes(null) ? `(${any} OR (data->>${fieldKey(column)}) IS NULL)` : any);
      } else if (want === null) {
        conds.push(`(data->>${fieldKey(column)}) IS NULL`);
      } else if ((typeof want === "string" || (typeof want === "number" && Number.isFinite(want))) && matchable(want)) {
        conds.push(keyColumn && typeof want === "string" ? `id = ${p(want)}` : `${expr} = ${p(JSON.stringify(want))}::jsonb`);
      } else {
        conds.push("false");             // undefined, a boolean, an object, an unstorable text: no stored value is ever equal to it
      }
    }
    return conds.length ? ` WHERE ${conds.join(" AND ")}` : "";
  }

  async find(table: string, where?: RowWhere, opts?: FindOpts) {
    const db = await this.db();
    assertWhere(where);
    if (!this.has(table)) {
      // The names are still checked, so a bad one fails the same way whether or not the table exists.
      for (const column of Object.keys(where ?? {})) PgRows.col(column);
      if (opts?.orderBy) PgRows.col(opts.orderBy[0]);
      return [];
    }
    const params: SqlParam[] = [];
    const p = (v: SqlParam) => { params.push(v); return `$${params.length}`; };
    let sql = `SELECT data FROM ${db.table(table)}${PgRows.filter(table, where, p)}`;
    if (opts?.orderBy) {
      const [column, d] = opts.orderBy;
      const expr = PgRows.col(column);
      const dir = d === "desc" ? "DESC" : "ASC";
      const type = `jsonb_typeof(${expr})`;
      sql += ` ORDER BY CASE ${type} WHEN 'number' THEN 1 WHEN 'string' THEN 2 ELSE 0 END ${dir},`
        + ` (CASE WHEN ${type} = 'number' THEN ${expr}::float8 END) ${dir},`
        + ` (CASE WHEN ${type} = 'string' THEN data->>${fieldKey(column)} END) COLLATE "C" ${dir}, id ASC`;
    }
    if (opts?.limit != null && opts.limit !== Infinity) {
      const n = Math.floor(Math.max(0, opts.limit));
      sql += ` LIMIT ${p(Number.isFinite(n) ? n : 0)}`;
    }
    // The contract's own test is applied once more to what came back: the statement narrows, `rowMatches` decides.
    return pickColumns((await db.all<{ data: Row }>(sql, ...params)).map((r) => r.data).filter((r) => rowMatches(r, where)), opts);
  }

  async write(ops: RowOp[]) {
    const db = await this.db();
    await this.inTx(db, async (q, created) => {
      for (const op of ops) {
        const name = await this.ensure(q, db, op.table, created);
        if (op.op !== "insert" && op.expectedUpdatedAt !== undefined) {
          const row = await q.get<{stamp:string}>(`SELECT data ->> 'updated_at' AS stamp FROM ${name} WHERE id = $1 FOR UPDATE`, op.id);
          if (row?.stamp !== op.expectedUpdatedAt) throw new StaleDoc();
        }
        if (op.op === "insert") {
          const pk = pkOf(op.table);
          if (op.row[pk] == null || op.row[pk] === "") throw new Error(`insert into ${op.table} without a ${pk}`);
          const key = pgText(assertRowKey(op.table, op.row[pk]), `${op.table} key`);
          // ON CONFLICT DO NOTHING instead of catching the error: an error would end the transaction.
          const n = await q.run(`INSERT INTO ${name} (id, data) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING`, key, pgJson(rowForStorage(op.row), `${op.table} row`));
          if (n === 0) throw uniqueFailed(op.table);
        } else if (op.op === "update") {
          const patch = pgJson(rowForStorage(op.patch), `${op.table} row`);
          const n = matchable(op.id) ? await q.run(`UPDATE ${name} SET data = data || $2::jsonb WHERE id = $1`, op.id, patch) : 0;
          if (n === 0) throw new MissingRow(`${op.table}/${op.id}`);
        } else if (matchable(op.id)) {
          await q.run(`DELETE FROM ${name} WHERE id = $1`, op.id);
        }
      }
    });
  }

  async bump(counter: string) {
    const db = await this.db();
    const key = pgText(assertRowKey("counters", counter), "counter name");
    return this.inTx(db, async (q, created) => {
      const name = await this.ensure(q, db, "counters", created);
      // One statement: the row lock of the upsert is what makes two bumps never return the same number.
      const r = await q.get<{ n: number }>(
        `INSERT INTO ${name} AS r (id, data) VALUES ($1, jsonb_build_object('name', $1::text, 'n', 1))
         ON CONFLICT (id) DO UPDATE SET data = jsonb_build_object('name', $1::text, 'n',
           (CASE WHEN jsonb_typeof(r.data->'n') = 'number' THEN (r.data->'n')::float8 ELSE 0 END) + 1)
         RETURNING (data->'n')::float8 AS n`, key);
      return Number(r?.n);
    });
  }
  async counter(name: string) {
    const r = await this.get("counters", name);
    return r ? Number(r.n) : null;
  }

  async tables() {
    const db = await this.db();
    const out: string[] = [];
    for (const t of this.known) if (await db.get(`SELECT 1 AS x FROM ${db.table(t)} LIMIT 1`)) out.push(t);
    return out.sort();
  }
  async readAll(table: string, offset: number, limit: number) {
    const db = await this.db();
    if (!this.has(table)) return [];
    return (await db.all<{ data: Row }>(`SELECT data FROM ${db.table(table)} ORDER BY id LIMIT $1 OFFSET $2`, Math.max(0, Math.floor(limit)), Math.max(0, Math.floor(offset)))).map((r) => r.data);
  }
  async readAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">) {
    const db = await this.db();
    if (!this.has(table)) return [];
    const n = Math.max(1, Math.floor(limit));
    const name = db.table(table);
    const rows = after === null
      ? await db.all<{ data: Row }>(`SELECT data FROM ${name} ORDER BY id LIMIT $1`, n)
      : await db.all<{ data: Row }>(`SELECT data FROM ${name} WHERE id > $1 ORDER BY id LIMIT $2`, pgText(after, "cursor"), n);
    return pickColumns(rows.map((r) => r.data), opts);
  }
  async writeAll(table: string, rows: Row[]) {
    const db = await this.db();
    const pk = pkOf(table);
    await this.inTx(db, async (q, created) => {
      const name = await this.ensure(q, db, table, created);
      for (const row of rows) {
        if (row[pk] == null || row[pk] === "") continue;
        const key = pgText(assertRowKey(table, row[pk]), `${table} key`);
        await q.run(`INSERT INTO ${name} (id, data) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO UPDATE SET data = excluded.data`, key, pgJson(rowForStorage(row), `${table} row`));
      }
    });
  }
  async count(table: string, where?: RowWhere) {
    const db = await this.db();
    assertWhere(where);
    if (!this.has(table)) return 0;
    const params: SqlParam[] = [];
    const filter = PgRows.filter(table, where, (v) => { params.push(v); return `$${params.length}`; });
    return Number((await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM ${db.table(table)}${filter}`, ...params))?.n ?? 0);
  }
}
