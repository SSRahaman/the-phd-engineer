import "server-only";
import { TTL_COLLECTIONS } from "../collections";
import { applyDocQuery, assertDocId, checkQuery, cleanDoc, effectiveOrder, holding, parseColl, type DocData, type DocQuery, type DocRow, type DocStore, type DocValue } from "../docs";
import type { SqliteDb, SqlValue } from "./db";

/**
 * The DocStore contract (`../docs.ts`) on the `docs` table of the SQLite file: users, sign-in
 * sessions, API tokens, devices, synced Claude sessions, settings.
 *
 * A document is one row: `coll` (the collection, with its partition), `id`, and `data` (the
 * document as JSON text). A query reads the JSON with SQLite's own JSON functions.
 *
 * What SQLite would get wrong on its own, and how each is put right HERE:
 *
 * >>> TYPES. `json_extract` gives 1 for the number 1 AND for `true`, and gives the JSON text of a
 * list where a string could be. The contract compares a value only with a value of its own type.
 * So every condition names the type it wants (`json_type`) beside the value.
 * >>> NULL. `== null` matches a field that IS null, never a field that is missing. `json_type`
 * answers 'null' for the first and SQL NULL for the second, which tells them apart.
 * >>> ORDER. null, then true/false, then numbers, then text; a document without the field is left
 * out; a tie is broken by the id IN THE SAME DIRECTION. Spelled out in ORDER BY, so LIMIT cuts
 * the same documents as on every other backend.
 *
 * >>> The answer is always passed through `applyDocQuery`, the contract's own definition, as a
 * second opinion on the rows SQL returned. The statement decides how much is READ; the contract
 * decides what is RETURNED.
 *
 * >>> NO `watch()`: one Node process owns the file, and the in-process live feed already reaches
 * every browser connected to it. (`lib/live.ts` uses `watch` only when a backend has it.)
 *
 * >>> `expireAt`. On Firestore a TTL policy deletes such a document "within a day or so". Here the
 * same job is a DELETE that runs at the first call and then at most once every few minutes — and,
 * as there, only for the collections the app declares as expiring (`TTL_COLLECTIONS`). It is a
 * backstop in both places: anything that must end on time is checked when it is read.
 */

const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * The JSON path of a top-level field, as a SQL text literal.
 * >>> `checkQuery` has already refused anything that is not a plain name; this refuses it again,
 * because this is the one string of a query that is written into the statement.
 */
function fieldPath(field: string): string {
  if (!FIELD_RE.test(field)) throw new Error(`invalid query field: ${JSON.stringify(field)}`);
  return `'$.${field}'`;
}

const TTL = new Set<string>(TTL_COLLECTIONS);
/** How often the expiry sweep may run. */
export const SWEEP_EVERY_MS = 5 * 60_000;

export interface SqliteDocOptions {
  /** The clock, for tests. */
  now?: () => number;
}

export class SqliteDocStore implements DocStore {
  private ready: Promise<SqliteDb> | null = null;
  private lastSweep = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;

  private readonly open: () => Promise<SqliteDb>;

  constructor(open: () => Promise<SqliteDb>, opts: SqliteDocOptions = {}) {
    this.open = open;
    this.now = opts.now ?? Date.now;
  }

  private handle(): Promise<SqliteDb> {
    return (this.ready ??= this.open().catch((err) => { this.ready = null; throw err; }));
  }

  /** The handle; and, when it is due, the expiry sweep. */
  private async db(): Promise<SqliteDb> {
    const db = await this.handle();
    if (this.now() - this.lastSweep >= SWEEP_EVERY_MS) this.sweep(db);
    return db;
  }

  private sweep(db: SqliteDb): number {
    this.lastSweep = this.now();
    return db.run("DELETE FROM docs WHERE expire_at IS NOT NULL AND expire_at < ?", new Date(this.lastSweep).toISOString());
  }

  /** Delete every expired document now. Resolves how many went. */
  async sweepExpired(): Promise<number> {
    return this.sweep(await this.handle());
  }

  /**
   * The value of the `expire_at` column for a document about to be stored.
   * >>> The same check the Firestore adapter makes, so a caller's mistake fails the same way on
   * both. The column is set only for a collection that is declared as expiring; the field itself
   * stays in the document exactly as it was written.
   */
  private static expiry(coll: string, id: string, doc: DocData): string | null {
    const v = doc.expireAt;
    if (v === undefined || v === null) return null;
    const ms = typeof v === "string" ? Date.parse(v) : NaN;
    if (Number.isNaN(ms)) throw new Error(`${coll}/${id}: expireAt must be an ISO-8601 timestamp string (or null), got ${JSON.stringify(v)}`);
    return TTL.has(parseColl(coll).name) ? new Date(ms).toISOString() : null;
  }

  private static put(db: SqliteDb, coll: string, id: string, doc: DocData): void {
    db.run(
      "INSERT INTO docs (coll, id, data, expire_at) VALUES (?, ?, ?, ?) ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, expire_at = excluded.expire_at",
      coll, id, JSON.stringify(doc), SqliteDocStore.expiry(coll, id, doc),
    );
  }
  private static read(db: SqliteDb, coll: string, id: string): DocData | null {
    const r = db.get<{ data: string }>("SELECT data FROM docs WHERE coll = ? AND id = ?", coll, id);
    return r ? (JSON.parse(r.data) as DocData) : null;
  }

  async get<T = DocData>(coll: string, id: string) {
    parseColl(coll); assertDocId(id);
    const d = SqliteDocStore.read(await this.db(), coll, id);
    return d ? ({ ...d, id } as DocRow<T>) : null;
  }

  async set(coll: string, id: string, data: DocData) {
    parseColl(coll); assertDocId(id);
    SqliteDocStore.put(await this.db(), coll, id, cleanDoc(data));
  }

  /** Every document is written, or none is. */
  async setMany(coll: string, rows: Array<{ id: string; data: DocData }>) {
    parseColl(coll);
    const clean = rows.map((r) => ({ id: assertDocId(r.id), doc: cleanDoc(r.data) }));
    const db = await this.db();
    db.tx(() => { for (const r of clean) SqliteDocStore.put(db, coll, r.id, r.doc); });
  }

  async create(coll: string, id: string, data: DocData) {
    parseColl(coll); assertDocId(id);
    const doc = cleanDoc(data);
    const db = await this.db();
    // One statement: the row is there afterwards either way, and `changes` says whether THIS call put it there.
    return db.run("INSERT INTO docs (coll, id, data, expire_at) VALUES (?, ?, ?, ?) ON CONFLICT(coll, id) DO NOTHING", coll, id, JSON.stringify(doc), SqliteDocStore.expiry(coll, id, doc)) === 1;
  }

  async patch(coll: string, id: string, data: DocData, expectedRevision?: string) {
    parseColl(coll); assertDocId(id);
    const change = cleanDoc(data);
    const db = await this.db();
    return db.tx(() => {
      const cur = SqliteDocStore.read(db, coll, id);
      if (!cur || (expectedRevision !== undefined && cur.revision !== expectedRevision)) return false;
      SqliteDocStore.put(db, coll, id, { ...cur, ...change });
      return true;
    });
  }

  async delete(coll: string, id: string) {
    parseColl(coll); assertDocId(id);
    (await this.db()).run("DELETE FROM docs WHERE coll = ? AND id = ?", coll, id);
  }

  /** The filter of a query as conditions, with the values that go into them. */
  private static conditions(coll: string, q: DocQuery | undefined): { conds: string; params: SqlValue[] } {
    const conds = ["coll = ?"];
    const params: SqlValue[] = [coll];
    for (const [field, op, value] of q?.where ?? []) {
      const path = fieldPath(field);
      const type = `json_type(data, ${path})`;
      const cell = `json_extract(data, ${path})`;
      const sqlOp = op === "==" ? "=" : op;            // checkQuery has limited `op` to the five it knows
      if (value === null) conds.push(`${type} = 'null'`);
      else if (typeof value === "boolean") {
        if (op === "==") conds.push(`${type} = '${value ? "true" : "false"}'`);
        else { conds.push(`${type} IN ('true','false') AND ${cell} ${sqlOp} ?`); params.push(value ? 1 : 0); }
      } else if (typeof value === "number") { conds.push(`${type} IN ('integer','real') AND ${cell} ${sqlOp} ?`); params.push(value); }
      else { conds.push(`${type} = 'text' AND ${cell} ${sqlOp} ?`); params.push(value as string); }
    }
    return { conds: conds.join(" AND "), params };
  }

  /**
   * What the STATEMENT ALONE returns for a query — public so the tests can hold it exact.
   *
   * >>> WHY this is tested apart from `select`: `select` runs the contract's own filter and sort
   *     over these rows afterwards. That second opinion would quietly repair a statement that
   *     matched too much or ordered wrongly — until a `limit` cut the wrong documents first.
   *     So the tests compare THIS with the reference adapter; the second pass must never be
   *     the thing that makes an answer right.
   */
  static sqlOnly(db: SqliteDb, coll: string, q?: DocQuery): DocRow[] {
    const { conds, params } = SqliteDocStore.conditions(coll, q);
    let sql = `SELECT id, data FROM docs WHERE ${conds}`;
    const order = effectiveOrder(q);
    if (order) {
      const path = fieldPath(order[0]);
      const dir = order[1] === "desc" ? "DESC" : "ASC";
      const type = `json_type(data, ${path})`;
      const rank = `CASE ${type} WHEN 'null' THEN 0 WHEN 'true' THEN 1 WHEN 'false' THEN 1 WHEN 'integer' THEN 2 WHEN 'real' THEN 2 WHEN 'text' THEN 3 ELSE 4 END`;
      // A list or an object has no order of its own (rank 4): those tie, and the id decides.
      const cell = `CASE WHEN ${type} IN ('object','array') THEN NULL ELSE json_extract(data, ${path}) END`;
      sql += ` AND ${type} IS NOT NULL ORDER BY ${rank} ${dir}, ${cell} ${dir}, id ${dir}`;
    } else {
      if (q?.afterId) { sql += " AND id > ?"; params.push(q.afterId); }
      sql += " ORDER BY id ASC";
    }
    if (q?.limit) { sql += " LIMIT ?"; params.push(q.limit); }
    return db.all<{ id: string; data: string }>(sql, ...params).map((r) => ({ ...(JSON.parse(r.data) as DocData), id: r.id }));
  }

  /** The documents a query asks for: the statement's rows, checked once more by the contract's own rules. */
  private static select(db: SqliteDb, coll: string, q?: DocQuery): DocRow[] {
    return applyDocQuery(SqliteDocStore.sqlOnly(db, coll, q), q);
  }

  async query<T = DocData>(coll: string, q?: DocQuery) {
    parseColl(coll); checkQuery(q);
    return SqliteDocStore.select(await this.db(), coll, q) as DocRow<T>[];
  }

  async count(coll: string, values: Record<string, DocValue>) {
    const q = holding(values);
    parseColl(coll); checkQuery(q);
    const { conds, params } = SqliteDocStore.conditions(coll, q);
    return Number((await this.db()).get<{ n: number }>(`SELECT count(*) AS n FROM docs WHERE ${conds}`, ...params)?.n ?? 0);
  }

  async increment(coll: string, id: string, field: string, by = 1) {
    parseColl(coll); assertDocId(id);
    const db = await this.db();
    return db.tx(() => {
      const cur = SqliteDocStore.read(db, coll, id) ?? {};
      const n = (typeof cur[field] === "number" ? (cur[field] as number) : 0) + by;
      SqliteDocStore.put(db, coll, id, { ...cur, [field]: n });
      return n;
    });
  }

  async deleteWhere(coll: string, q?: DocQuery) {
    parseColl(coll); checkQuery(q);
    const db = await this.db();
    return db.tx(() => {
      const hits = SqliteDocStore.select(db, coll, q);
      for (const h of hits) db.run("DELETE FROM docs WHERE coll = ? AND id = ?", coll, h.id);
      return hits.length;
    });
  }

  async names(): Promise<string[]> { return [...new Set((await this.collections()).map((c) => parseColl(c).name))]; }
  /** Every collection key that holds documents (`name` and `name/partition`). */
  async collections(): Promise<string[]> {
    return (await this.db()).all<{ coll: string }>("SELECT DISTINCT coll FROM docs ORDER BY coll").map((r) => r.coll);
  }
}
