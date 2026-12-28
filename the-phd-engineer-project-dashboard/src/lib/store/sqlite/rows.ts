import { MissingRow, StaleDoc } from "../rows";
import "server-only";
import { assertTable, assertWhere, pickColumns, pkOf, rowMatches, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "../rows";
import { assertRowKey, colExpr, rowForStorage, uniqueFailed } from "../sqlShared";
import { createRowTable, rowTableName, type SqliteDb, type SqlValue } from "./db";

/**
 * The row seam on SQLite — the whole DataStore (`rowStore.ts`) runs on these few statements.
 *
 * Everything that is peculiar to SQLite is dealt with HERE, so rowStore.ts never has to know:
 *
 * >>> "HAS NO VALUE". A null filter must match a column that holds null AND a row that never had
 * the column. `json_extract` answers NULL for both, so `IS NULL` is the whole rule.
 * >>> TYPES. `json_extract` gives back text for a JSON string and a number for a JSON number, and
 * SQLite never calls a text equal to a number when neither side is a typed column. So "1" does
 * not match 1 — the same answer the memory driver gives.
 * >>> ORDER. SQLite sorts NULL, then numbers, then text byte by byte; on UTF-8 that is code-point
 * order. That is `compareCells` (rows.ts) exactly, so ORDER BY and LIMIT run in the database.
 * >>> "IS ANY OF THESE" goes in as ONE parameter (a JSON list read back with `json_each`): the
 * statement text is the same for 2 values and for 2,000, and no parameter limit applies.
 * >>> AN UPDATE keeps an explicit null. SQLite's `json_patch` would DELETE a key that is set to
 * null, so the row is read, merged in code and written back, inside the one transaction.
 *
 * >>> RULE: every value is a statement parameter. The only text built into a statement is a
 * table name (checked by `rowTableName`) and a column name (checked by `colExpr`).
 *
 * >>> A table outside the built-in list (an old workspace can carry one) is created the first
 * time something is WRITTEN to it. Reading one that does not exist finds nothing and creates
 * nothing.
 */
export class SqliteRows implements RowDriver {
  readonly backend = "sqlite";
  private ready: Promise<SqliteDb> | null = null;
  private readonly known = new Set<string>();

  /** `open` resolves the handle; `owns` says whether `close()` should close it. */
  private readonly open: () => Promise<SqliteDb>;
  private readonly owns: boolean;
  constructor(open: () => Promise<SqliteDb>, owns = false) { this.open = open; this.owns = owns; }

  private db(): Promise<SqliteDb> {
    return (this.ready ??= this.open().then((db) => {
      for (const { name } of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'r\\_%' ESCAPE '\\'")) {
        this.known.add(name.slice(2));
      }
      return db;
    }).catch((err) => { this.ready = null; throw err; }));
  }

  private has(table: string): boolean { assertTable(table); return this.known.has(table); }
  private ensure(db: SqliteDb, table: string): string {
    if (!this.has(table)) { createRowTable(db, table); this.known.add(table); }
    return rowTableName(table);
  }
  private static parse(r: { data: string }): Row { return JSON.parse(r.data) as Row; }

  async init() { await this.db(); }
  async ping() { (await this.db()).get("SELECT 1 AS ok"); }
  close() {
    if (!this.owns) return;
    void this.ready?.then((db) => db.close(), () => {});
    this.ready = null;
  }

  async get(table: string, id: string) {
    const db = await this.db();
    if (!this.has(table)) return null;
    const r = db.get<{ data: string }>(`SELECT data FROM ${rowTableName(table)} WHERE id = ?`, String(id));
    return r ? SqliteRows.parse(r) : null;
  }

  /** The filter as the end of a statement, with the values that go into it. */
  private static filter(table: string, where: RowWhere | undefined): { sql: string; params: SqlValue[] } {
    const conds: string[] = [];
    const params: SqlValue[] = [];
    for (const [column, want] of Object.entries(where ?? {}) as Array<[string, unknown]>) {
      // The key has a column of its own. It is text, so it is only used when the value asked for is text.
      const keyColumn = column === pkOf(table);
      if (Array.isArray(want)) {
        // Only text and numbers go into the list: JSON `true` would come back from json_each as 1 and
        // match a stored 1, which the contract says it must not.
        const list = (want as unknown[]).filter((v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)));
        const expr = keyColumn && list.every((v) => typeof v === "string") ? "id" : colExpr(column);
        const any = `${expr} IN (SELECT value FROM json_each(?))`;
        // A null in the list means "or has no value"; SQL's IN never matches NULL, so it is said separately.
        conds.push((want as unknown[]).includes(null) ? `(${any} OR ${colExpr(column)} IS NULL)` : any);
        params.push(JSON.stringify(list));
      } else if (want === null) {
        conds.push(`${colExpr(column)} IS NULL`);
      } else if (typeof want === "string" || typeof want === "number") {
        conds.push(`${keyColumn && typeof want === "string" ? "id" : colExpr(column)} = ?`);
        params.push(want);
      } else {
        colExpr(column);                 // the name is still checked
        conds.push("0");                 // undefined, a boolean, an object: no stored value is ever equal to it
      }
    }
    return { sql: conds.length ? ` WHERE ${conds.join(" AND ")}` : "", params };
  }

  async find(table: string, where?: RowWhere, opts?: FindOpts) {
    const db = await this.db();
    assertWhere(where);
    if (!this.has(table)) return [];
    const { sql: filter, params } = SqliteRows.filter(table, where);
    let sql = `SELECT data FROM ${rowTableName(table)}${filter}`;
    if (opts?.orderBy) sql += ` ORDER BY ${colExpr(opts.orderBy[0])} ${opts.orderBy[1] === "desc" ? "DESC" : "ASC"}, id ASC`;
    if (opts?.limit != null && opts.limit !== Infinity) {
      const n = Math.floor(Math.max(0, opts.limit));
      sql += " LIMIT ?";
      params.push(Number.isFinite(n) ? n : 0);
    }
    // The contract's own test is applied once more to what came back: the statement narrows, `rowMatches` decides.
    return pickColumns(db.all<{ data: string }>(sql, ...params).map(SqliteRows.parse).filter((r) => rowMatches(r, where)), opts);
  }

  async write(ops: RowOp[]) {
    const db = await this.db();
    db.tx(() => {
      for (const op of ops) {
        const name = this.ensure(db, op.table);
        if (op.op !== "insert" && op.expectedUpdatedAt !== undefined) {
          const row = db.get<{data:string}>(`SELECT data FROM ${name} WHERE id = ?`, op.id);
          if (!row || (SqliteRows.parse(row).updated_at ?? null) !== op.expectedUpdatedAt) throw new StaleDoc();
        }
        if (op.op === "insert") {
          const pk = pkOf(op.table);
          if (op.row[pk] == null || op.row[pk] === "") throw new Error(`insert into ${op.table} without a ${pk}`);
          const key = assertRowKey(op.table, op.row[pk]);
          try {
            db.run(`INSERT INTO ${name} (id, data) VALUES (?, ?)`, key, JSON.stringify(rowForStorage(op.row)));
          } catch (err) {
            if (/UNIQUE constraint failed/i.test(err instanceof Error ? err.message : String(err))) throw uniqueFailed(op.table);
            throw err;
          }
        } else if (op.op === "update") {
          const cur = db.get<{ data: string }>(`SELECT data FROM ${name} WHERE id = ?`, op.id);
          if (!cur) throw new MissingRow(`${op.table}/${op.id}`);
          const merged = { ...SqliteRows.parse(cur), ...rowForStorage(op.patch) };
          db.run(`UPDATE ${name} SET data = ? WHERE id = ?`, JSON.stringify(merged), op.id);
        } else {
          db.run(`DELETE FROM ${name} WHERE id = ?`, op.id);
        }
      }
    });
  }

  async bump(counter: string) {
    const db = await this.db();
    const key = assertRowKey("counters", counter);
    return db.tx(() => {
      const name = this.ensure(db, "counters");
      const cur = db.get<{ data: string }>(`SELECT data FROM ${name} WHERE id = ?`, key);
      const n = Number((cur ? SqliteRows.parse(cur).n : 0) ?? 0) + 1;
      db.run(`INSERT INTO ${name} (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, key, JSON.stringify({ name: key, n }));
      return n;
    });
  }
  async counter(name: string) {
    const r = await this.get("counters", name);
    return r ? Number(r.n) : null;
  }

  async tables() {
    const db = await this.db();
    return [...this.known].filter((t) => db.get(`SELECT 1 AS x FROM ${rowTableName(t)} LIMIT 1`) !== undefined).sort();
  }
  async readAll(table: string, offset: number, limit: number) {
    const db = await this.db();
    if (!this.has(table)) return [];
    return db.all<{ data: string }>(`SELECT data FROM ${rowTableName(table)} ORDER BY id LIMIT ? OFFSET ?`, Math.max(0, Math.floor(limit)), Math.max(0, Math.floor(offset))).map(SqliteRows.parse);
  }
  async readAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">) {
    const db = await this.db();
    if (!this.has(table)) return [];
    const n = Math.max(1, Math.floor(limit));
    const name = rowTableName(table);
    const rows = after === null
      ? db.all<{ data: string }>(`SELECT data FROM ${name} ORDER BY id LIMIT ?`, n)
      : db.all<{ data: string }>(`SELECT data FROM ${name} WHERE id > ? ORDER BY id LIMIT ?`, after, n);
    return pickColumns(rows.map(SqliteRows.parse), opts);
  }
  async writeAll(table: string, rows: Row[]) {
    const db = await this.db();
    const pk = pkOf(table);
    db.tx(() => {
      const name = this.ensure(db, table);
      for (const row of rows) {
        if (row[pk] == null || row[pk] === "") continue;
        db.run(`INSERT INTO ${name} (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, assertRowKey(table, row[pk]), JSON.stringify(rowForStorage(row)));
      }
    });
  }
  async count(table: string, where?: RowWhere) {
    const db = await this.db();
    assertWhere(where);
    if (!this.has(table)) return 0;
    const { sql, params } = SqliteRows.filter(table, where);
    return Number(db.get<{ n: number }>(`SELECT count(*) AS n FROM ${rowTableName(table)}${sql}`, ...params)?.n ?? 0);
  }
}
