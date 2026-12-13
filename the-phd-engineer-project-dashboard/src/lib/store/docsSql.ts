import "server-only";
import type { DatabaseSync } from "node:sqlite";
import { applyDocQuery, assertDocId, checkQuery, cleanDoc, parseColl, type DocData, type DocQuery, type DocRow, type DocStore } from "./docs";

/**
 * DocStore on a SQL database — ONE table, documents as JSON text.
 *
 *     docs (coll, id, rev, data)   PRIMARY KEY (coll, id)
 *
 * >>> WHY JSON text + filtering in JS instead of real columns: the whole point of the DocStore
 * seam is that a new entity costs zero schema work on any backend. `query` loads the collection
 * (callers keep collections small by partitioning — see docs.ts) and runs the SAME
 * `applyDocQuery` every adapter shares, so SQLite, Postgres and MariaDB cannot disagree about a
 * comparison, a sort or a null.
 *
 * >>> WHY `rev`: `patch` and `increment` are read-modify-write. Rather than hold a transaction
 * (which would need a dedicated connection on a pooled server), every write carries the revision
 * it read: `UPDATE … WHERE rev = ?`. Zero rows changed means someone else wrote first — re-read
 * and retry. That is atomic on every SQL server with nothing but single statements.
 */

export interface DocSqlDriver {
  all(sql: string, params: unknown[]): Promise<Record<string, unknown>[]>;
  /** Resolves the number of rows the statement changed. */
  run(sql: string, params: unknown[]): Promise<number>;
  /** `INSERT INTO docs (coll,id,rev,data) VALUES (?,?,0,?)` that silently does nothing when the key exists. */
  readonly insertIgnore: string;
  /** `INSERT …` that replaces the row when the key exists (rev is bumped, never reset). */
  readonly upsert: string;
}

export const SQLITE_DOCS_DDL = `
CREATE TABLE IF NOT EXISTS docs (
  coll TEXT NOT NULL,
  id   TEXT NOT NULL,
  rev  INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  PRIMARY KEY (coll, id)
);`;

/** The driver for node:sqlite (synchronous underneath; wrapped so the adapter is driver-agnostic). */
export function sqliteDocDriver(db: DatabaseSync): DocSqlDriver {
  type P = Parameters<ReturnType<DatabaseSync["prepare"]>["run"]>;
  return {
    async all(sql, params) { return db.prepare(sql).all(...(params as P)) as Record<string, unknown>[]; },
    async run(sql, params) { return Number(db.prepare(sql).run(...(params as P)).changes); },
    insertIgnore: "INSERT OR IGNORE INTO docs (coll, id, rev, data) VALUES (?, ?, 0, ?)",
    upsert: "INSERT INTO docs (coll, id, rev, data) VALUES (?, ?, 0, ?) ON CONFLICT (coll, id) DO UPDATE SET data = excluded.data, rev = docs.rev + 1",
  };
}

const MAX_CAS_RETRIES = 12;

export class SqlDocStore implements DocStore {
  constructor(private q: DocSqlDriver) {}

  private key(coll: string): string {
    const { name, partition } = parseColl(coll);
    return partition === null ? name : `${name}/${partition}`;
  }

  private async row(coll: string, id: string): Promise<{ rev: number; data: DocData } | null> {
    const rows = await this.q.all("SELECT rev, data FROM docs WHERE coll = ? AND id = ?", [coll, id]);
    if (!rows.length) return null;
    return { rev: Number(rows[0].rev), data: JSON.parse(String(rows[0].data)) as DocData };
  }

  async get<T = DocData>(coll: string, id: string): Promise<DocRow<T> | null> {
    const r = await this.row(this.key(coll), assertDocId(id));
    return r ? ({ ...r.data, id } as DocRow<T>) : null;
  }

  async set(coll: string, id: string, data: DocData): Promise<void> {
    await this.q.run(this.q.upsert, [this.key(coll), assertDocId(id), JSON.stringify(cleanDoc(data))]);
  }

  async create(coll: string, id: string, data: DocData): Promise<boolean> {
    return (await this.q.run(this.q.insertIgnore, [this.key(coll), assertDocId(id), JSON.stringify(cleanDoc(data))])) > 0;
  }

  async patch(coll: string, id: string, data: DocData): Promise<boolean> {
    const k = this.key(coll);
    assertDocId(id);
    const add = cleanDoc(data);
    for (let i = 0; i < MAX_CAS_RETRIES; i++) {
      const cur = await this.row(k, id);
      if (!cur) return false;
      const n = await this.q.run("UPDATE docs SET data = ?, rev = rev + 1 WHERE coll = ? AND id = ? AND rev = ?",
        [JSON.stringify({ ...cur.data, ...add }), k, id, cur.rev]);
      if (n > 0) return true;
    }
    throw new Error(`could not update ${k}/${id} — too many concurrent writers`);
  }

  async delete(coll: string, id: string): Promise<void> {
    await this.q.run("DELETE FROM docs WHERE coll = ? AND id = ?", [this.key(coll), assertDocId(id)]);
  }

  async query<T = DocData>(coll: string, q?: DocQuery): Promise<DocRow<T>[]> {
    checkQuery(q);
    const rows = await this.q.all("SELECT id, data FROM docs WHERE coll = ?", [this.key(coll)]);
    const docs = rows.map((r) => ({ ...(JSON.parse(String(r.data)) as DocData), id: String(r.id) }) as DocRow<DocData>);
    return applyDocQuery(docs, q) as DocRow<T>[];
  }

  async increment(coll: string, id: string, field: string, by = 1): Promise<number> {
    const k = this.key(coll);
    assertDocId(id);
    for (let i = 0; i < MAX_CAS_RETRIES; i++) {
      const cur = await this.row(k, id);
      if (!cur) {
        if ((await this.q.run(this.q.insertIgnore, [k, id, JSON.stringify({ [field]: by })])) > 0) return by;
        continue; // someone created it between our read and our insert — go round again
      }
      const next = (typeof cur.data[field] === "number" ? (cur.data[field] as number) : 0) + by;
      const n = await this.q.run("UPDATE docs SET data = ?, rev = rev + 1 WHERE coll = ? AND id = ? AND rev = ?",
        [JSON.stringify({ ...cur.data, [field]: next }), k, id, cur.rev]);
      if (n > 0) return next;
    }
    throw new Error(`could not increment ${k}/${id}.${field} — too many concurrent writers`);
  }

  async deleteWhere(coll: string, q?: DocQuery): Promise<number> {
    const k = this.key(coll);
    if (!q || (!q.where?.length && !q.limit)) return this.q.run("DELETE FROM docs WHERE coll = ?", [k]);
    const hits = await this.query(coll, q);
    let n = 0;
    for (let i = 0; i < hits.length; i += 200) {
      const ids = hits.slice(i, i + 200).map((h) => h.id);
      n += await this.q.run(`DELETE FROM docs WHERE coll = ? AND id IN (${ids.map(() => "?").join(",")})`, [k, ...ids]);
    }
    return n;
  }

  /** Every collection key that holds at least one document (`name` and `name/partition`). Migration + backup only. */
  async collections(): Promise<string[]> {
    return (await this.q.all("SELECT DISTINCT coll FROM docs ORDER BY coll", [])).map((r) => String(r.coll));
  }
}
