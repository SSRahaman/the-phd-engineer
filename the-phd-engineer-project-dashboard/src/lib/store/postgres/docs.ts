import "server-only";
import { TTL_COLLECTIONS } from "../collections";
import { applyDocQuery, assertDocId, checkQuery, cleanDoc, effectiveOrder, holding, parseColl, type DocData, type DocQuery, type DocRow, type DocStore, type DocValue } from "../docs";
import { matchable, pgJson, pgText, type PgDb, type Sql, type SqlParam } from "./pool";

/**
 * The DocStore contract (`../docs.ts`) on the `docs` table of the PostgreSQL schema: users,
 * sign-in sessions, API tokens, devices, synced Claude sessions, settings. The SQLite adapter
 * (`sqlite/docs.ts`) is the precedent; the layout is the same, the data column is `jsonb`.
 *
 * What PostgreSQL would get wrong on its own, and how each is put right HERE:
 *
 * >>> TYPES. `==` compares jsonb with jsonb, which is type-strict: 1 is not true and not "1".
 * An inequality names the type it wants (`jsonb_typeof`) and casts only inside a CASE that has
 * checked it — SQL does not promise to test the type before it casts, and `'abc'::float8` throws.
 * >>> NULL. `== null` matches a field that IS null, never a missing one: `jsonb_typeof` answers
 * 'null' for the first and SQL NULL for the second.
 * >>> ORDER. null, then true/false, then numbers, then text by code point (`COLLATE "C"`); lists
 * and objects last, in id order; a document without the field is left out (`data ? 'f'`); a tie
 * goes to the id IN THE SAME DIRECTION. Spelled out in ORDER BY, so LIMIT cuts the same documents
 * as on every other backend.
 * >>> ARITHMETIC. `increment` adds in float8 — binary doubles, like JavaScript and Firestore — not
 * in numeric, which would give 0.3 for 0.1 + 0.2 where every other backend gives
 * 0.30000000000000004 (local-data.md §4, gap 22).
 *
 * >>> The answer is always passed through `applyDocQuery`, the contract's own definition, as a
 * second opinion on the rows SQL returned. The statement decides how much is READ; the contract
 * decides what is RETURNED. `sqlOnly` is public so the tests can hold the statement alone exact.
 *
 * >>> NO `watch()`: one Node process owns the schema, and the in-process live feed reaches every
 * browser connected to it.
 *
 * >>> `expireAt`, as on SQLite: a DELETE that runs at the first call and then at most once every few
 * minutes, only for the collections the app declares as expiring (`TTL_COLLECTIONS`). A backstop,
 * as Firestore's TTL policy is: anything that must end on time is checked when it is read.
 */

const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * A top-level field as a jsonb key literal.
 * >>> `checkQuery` has already refused anything that is not a plain name; this refuses it again,
 * because this is the one string of a query that is written into the statement.
 */
function key(field: string): string {
  if (!FIELD_RE.test(field)) throw new Error(`invalid query field: ${JSON.stringify(field)}`);
  return `'${field}'`;
}

const TTL = new Set<string>(TTL_COLLECTIONS);
/** How often the expiry sweep may run. */
export const SWEEP_EVERY_MS = 5 * 60_000;

export interface PgDocOptions {
  /** The clock, for tests. */
  now?: () => number;
}

const PG_OP: Record<string, string> = { "<": "<", "<=": "<=", ">": ">", ">=": ">=" };

export class PgDocStore implements DocStore {
  private ready: Promise<PgDb> | null = null;
  private lastSweep = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;

  private readonly open: () => Promise<PgDb>;

  constructor(open: () => Promise<PgDb>, opts: PgDocOptions = {}) {
    this.open = open;
    this.now = opts.now ?? Date.now;
  }

  private handle(): Promise<PgDb> {
    return (this.ready ??= this.open().catch((err) => { this.ready = null; throw err; }));
  }

  /** The handle; and, when it is due, the expiry sweep. */
  private async db(): Promise<PgDb> {
    const db = await this.handle();
    if (this.now() - this.lastSweep >= SWEEP_EVERY_MS) await this.sweep(db);
    return db;
  }

  private sweep(db: PgDb): Promise<number> {
    this.lastSweep = this.now();
    return db.run(`DELETE FROM ${db.docs} WHERE expire_at IS NOT NULL AND expire_at < $1::timestamptz`, new Date(this.lastSweep).toISOString());
  }

  /** Delete every expired document now. Resolves how many went. */
  async sweepExpired(): Promise<number> {
    return this.sweep(await this.handle());
  }

  /**
   * The value of the `expire_at` column for a document about to be stored.
   * >>> The same check the Firestore and SQLite adapters make, so a caller's mistake fails the same
   * way everywhere. The column is set only for a collection that is declared as expiring; the
   * field itself stays in the document exactly as it was written.
   */
  private static expiry(coll: string, id: string, doc: DocData): string | null {
    const v = doc.expireAt;
    if (v === undefined || v === null) return null;
    const ms = typeof v === "string" ? Date.parse(v) : NaN;
    if (Number.isNaN(ms)) throw new Error(`${coll}/${id}: expireAt must be an ISO-8601 timestamp string (or null), got ${JSON.stringify(v)}`);
    return TTL.has(parseColl(coll).name) ? new Date(ms).toISOString() : null;
  }

  private static put(q: Sql, db: PgDb, coll: string, id: string, doc: DocData): Promise<number> {
    return q.run(
      `INSERT INTO ${db.docs} (coll, id, data, expire_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz) ON CONFLICT (coll, id) DO UPDATE SET data = excluded.data, expire_at = excluded.expire_at`,
      coll, id, pgJson(doc, "document"), PgDocStore.expiry(coll, id, doc),
    );
  }

  async get<T = DocData>(coll: string, id: string) {
    parseColl(coll); assertDocId(id);
    const db = await this.db();
    const r = await db.get<{ data: DocData }>(`SELECT data FROM ${db.docs} WHERE coll = $1 AND id = $2`, coll, id);
    return r ? ({ ...r.data, id } as DocRow<T>) : null;
  }

  async set(coll: string, id: string, data: DocData) {
    parseColl(coll); assertDocId(id);
    const doc = cleanDoc(data);
    const db = await this.db();
    await PgDocStore.put(db, db, coll, id, doc);
  }

  /** Every document is written, or none is. */
  async setMany(coll: string, rows: Array<{ id: string; data: DocData }>) {
    parseColl(coll);
    const clean = rows.map((r) => ({ id: assertDocId(r.id), doc: cleanDoc(r.data) }));
    if (!clean.length) return;
    // Checked before the transaction opens: a refusal costs no round trip.
    for (const r of clean) { pgJson(r.doc, "document"); PgDocStore.expiry(coll, r.id, r.doc); }
    const db = await this.db();
    await db.tx(async (q) => { for (const r of clean) await PgDocStore.put(q, db, coll, r.id, r.doc); });
  }

  async create(coll: string, id: string, data: DocData) {
    parseColl(coll); assertDocId(id);
    const doc = cleanDoc(data);
    const db = await this.db();
    // One statement: the row is there afterwards either way, and the count says whether THIS call put it there.
    return (await db.run(
      `INSERT INTO ${db.docs} (coll, id, data, expire_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz) ON CONFLICT (coll, id) DO NOTHING`,
      coll, id, pgJson(doc, "document"), PgDocStore.expiry(coll, id, doc),
    )) === 1;
  }

  async patch(coll: string, id: string, data: DocData, expectedRevision?: string) {
    parseColl(coll); assertDocId(id);
    const change = cleanDoc(data);
    const json = pgJson(change, "document");
    // The expiry changes only when the patch names expireAt; it is checked like a whole document's.
    const touchesExpiry = Object.prototype.hasOwnProperty.call(change, "expireAt");
    const expiry = touchesExpiry ? PgDocStore.expiry(coll, id, change) : null;
    const db = await this.db();
    // One statement and a row lock: two patches of different fields both land (`||` keeps a null).
    return (await db.run(
      `UPDATE ${db.docs} SET data = data || $3::jsonb, expire_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE expire_at END WHERE coll = $1 AND id = $2 AND ($6::text IS NULL OR data->>'revision' = $6)`,
      coll, id, json, touchesExpiry, expiry, expectedRevision ?? null,
    )) === 1;
  }

  async delete(coll: string, id: string) {
    parseColl(coll); assertDocId(id);
    const db = await this.db();
    await db.run(`DELETE FROM ${db.docs} WHERE coll = $1 AND id = $2`, coll, id);
  }

  /** The filter of a query as conditions, with the values that go into them. `p` takes in one more value and gives its place. */
  private static conditions(coll: string, query: DocQuery | undefined): { conds: string; params: SqlParam[]; p: (v: SqlParam) => string } {
    const conds = ["coll = $1"];
    const params: SqlParam[] = [coll];
    const p = (v: SqlParam) => { params.push(v); return `$${params.length}`; };
    for (const [field, op, value] of query?.where ?? []) {
      const k = key(field);
      const type = `jsonb_typeof(data->${k})`;
      if (!matchable(value)) {
        // A text no stored value can hold. Equal to nothing; ordered against everything only by
        // rules PostgreSQL cannot apply to it, so an inequality on it is refused in a sentence.
        if (op === "==") { conds.push("false"); continue; }
        throw new Error(`PostgreSQL cannot compare with a text that holds the NUL character or a lone surrogate (the query on "${field}")`);
      }
      if (typeof value === "number" && Number.isNaN(value)) { conds.push("false"); continue; }   // NaN equals and orders against nothing
      if (op === "==") {
        // jsonb holds no Infinity: JSON would write it as null, which must not match a null.
        if (typeof value === "number" && !Number.isFinite(value)) { conds.push("false"); continue; }
        conds.push(value === null ? `${type} = 'null'` : `(data->${k}) = ${p(JSON.stringify(value))}::jsonb`);
        continue;
      }
      const sqlOp = PG_OP[op];                            // checkQuery has limited `op` to the five it knows
      if (typeof value === "boolean") conds.push(`(CASE WHEN ${type} = 'boolean' THEN (data->${k})::boolean END) ${sqlOp} ${p(value)}::boolean`);
      else if (typeof value === "number") conds.push(`(CASE WHEN ${type} = 'number' THEN (data->${k})::float8 END) ${sqlOp} ${p(value)}::float8`);
      else conds.push(`(CASE WHEN ${type} = 'string' THEN data->>${k} END) COLLATE "C" ${sqlOp} ${p(value as string)}::text`);
    }
    return { conds: conds.join(" AND "), params, p };
  }

  /**
   * What the STATEMENT ALONE returns for a query — public so the tests can hold it exact.
   *
   * >>> WHY this is tested apart from `select`: `select` runs the contract's own filter and sort
   *     over these rows afterwards. That second opinion would quietly repair a statement that
   *     matched too much or ordered wrongly — until a `limit` cut the wrong documents first.
   */
  static async sqlOnly(q: Sql, db: PgDb, coll: string, query?: DocQuery): Promise<DocRow[]> {
    const { conds, params, p } = PgDocStore.conditions(coll, query);
    let sql = `SELECT id, data FROM ${db.docs} WHERE ${conds}`;
    const order = effectiveOrder(query);
    if (order) {
      const k = key(order[0]);
      const dir = order[1] === "desc" ? "DESC" : "ASC";
      const type = `jsonb_typeof(data->${k})`;
      const rank = `CASE ${type} WHEN 'null' THEN 0 WHEN 'boolean' THEN 1 WHEN 'number' THEN 2 WHEN 'string' THEN 3 ELSE 4 END`;
      // A list or an object has no order of its own (rank 4): every typed value below is null for
      // it, so those tie, and the id decides.
      sql += ` AND data ? ${k} ORDER BY ${rank} ${dir},`
        + ` (CASE WHEN ${type} = 'boolean' THEN (data->${k})::boolean END) ${dir},`
        + ` (CASE WHEN ${type} = 'number' THEN (data->${k})::float8 END) ${dir},`
        + ` (CASE WHEN ${type} = 'string' THEN data->>${k} END) COLLATE "C" ${dir}, id ${dir}`;
    } else {
      if (query?.afterId) sql += ` AND id > ${p(query.afterId)}`;
      sql += " ORDER BY id ASC";
    }
    if (query?.limit) sql += ` LIMIT ${p(query.limit)}`;
    return (await q.all<{ id: string; data: DocData }>(sql, ...params)).map((r) => ({ ...r.data, id: r.id }));
  }

  /** The documents a query asks for: the statement's rows, checked once more by the contract's own rules. */
  private static async select(q: Sql, db: PgDb, coll: string, query?: DocQuery): Promise<DocRow[]> {
    return applyDocQuery(await PgDocStore.sqlOnly(q, db, coll, query), query);
  }

  async query<T = DocData>(coll: string, q?: DocQuery) {
    parseColl(coll); checkQuery(q);
    const db = await this.db();
    return (await PgDocStore.select(db, db, coll, q)) as DocRow<T>[];
  }

  async count(coll: string, values: Record<string, DocValue>) {
    const q = holding(values);
    parseColl(coll); checkQuery(q);
    const db = await this.db(), { conds, params } = PgDocStore.conditions(coll, q);
    return Number((await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM ${db.docs} WHERE ${conds}`, ...params))?.n ?? 0);
  }

  async increment(coll: string, id: string, field: string, by = 1) {
    parseColl(coll); assertDocId(id);
    const db = await this.db();
    // One upsert: the row lock makes ten concurrent increments return ten different numbers. The
    // field is a parameter here (`data->$3`), so any text may be counted, as on the other backends.
    const r = await db.get<{ n: number }>(
      `INSERT INTO ${db.docs} AS d (coll, id, data, expire_at) VALUES ($1, $2, jsonb_build_object($3::text, $4::float8), NULL)
       ON CONFLICT (coll, id) DO UPDATE SET data = d.data || jsonb_build_object($3::text,
         (CASE WHEN jsonb_typeof(d.data->$3::text) = 'number' THEN (d.data->$3::text)::float8 ELSE 0 END) + $4::float8)
       RETURNING (data->$3::text)::float8 AS n`,
      coll, id, pgText(field, "field name"), by,
    );
    return Number(r?.n);
  }

  async deleteWhere(coll: string, q?: DocQuery) {
    parseColl(coll); checkQuery(q);
    const db = await this.db();
    return db.tx(async (t) => {
      const ids = (await PgDocStore.select(t, db, coll, q)).map((h) => h.id);
      if (!ids.length) return 0;
      return t.run(`DELETE FROM ${db.docs} WHERE coll = $1 AND id = ANY($2::text[])`, coll, ids);
    });
  }

  async names(): Promise<string[]> { return [...new Set((await this.collections()).map((c) => parseColl(c).name))]; }
  /** Every collection key that holds documents (`name` and `name/partition`). */
  async collections(): Promise<string[]> {
    const db = await this.db();
    return (await db.all<{ coll: string }>(`SELECT DISTINCT coll FROM ${db.docs} ORDER BY coll`)).map((r) => r.coll);
  }
}
