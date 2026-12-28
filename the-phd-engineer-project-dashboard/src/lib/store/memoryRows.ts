import { MissingRow, StaleDoc } from "./rows";
import { compareStrings } from "./docs";
import { applyFindOpts, assertTable, assertWhere, pickColumns, pkOf, rowMatches, type FindOpts, type Row, type RowDriver, type RowOp, type RowWhere } from "./rows";

/**
 * The row contract, held in memory — the REFERENCE implementation every other driver is
 * measured against, and the `memory` backend.
 *
 * >>> What it is for: the test suite (the whole DataStore runs on it with no emulator and no
 * network) and trying the dashboard with zero setup (`PHD_DB_BACKEND=memory`).
 * >>> RESTRICTION: nothing is persisted — every row is gone when the process stops. It is never
 * the default, and the app says so loudly when it is selected.
 */
export class MemoryRows implements RowDriver {
  readonly backend = "memory";
  private tablesById = new Map<string, Map<string, Row>>();

  private table(name: string): Map<string, Row> {
    assertTable(name);
    let t = this.tablesById.get(name);
    if (!t) { t = new Map(); this.tablesById.set(name, t); }
    return t;
  }
  /** Rows never alias what a caller holds: a stored row is a copy, and so is every row handed out. */
  private static copy(row: Row): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(row)) if (v !== undefined) out[k] = typeof v === "boolean" ? (v ? 1 : 0) : v;
    return out;
  }

  async init() { /* nothing to create */ }
  async ping() { /* always there */ }

  async get(table: string, id: string) {
    const r = this.table(table).get(id);
    return r ? MemoryRows.copy(r) : null;
  }
  async find(table: string, where?: RowWhere, opts?: FindOpts) {
    assertWhere(where);
    return applyFindOpts([...this.table(table).values()].filter((r) => rowMatches(r, where)), opts).map(MemoryRows.copy);
  }
  async write(ops: RowOp[]) {
    // Validate against a scratch view first, so a failing op leaves nothing behind.
    const seen = new Map<string, boolean>();
    const has = (table: string, key: string) => seen.get(`${table}\u0000${key}`) ?? this.table(table).has(key);
    for (const op of ops) {
      if (op.op !== "insert" && op.expectedUpdatedAt !== undefined) {
        const cur = this.table(op.table).get(op.id);
        if (!cur || (cur.updated_at ?? null) !== op.expectedUpdatedAt) throw new StaleDoc();
      }
      const key = op.op === "insert" ? String(op.row[pkOf(op.table)] ?? "") : op.id;
      if (op.op === "insert") {
        if (!key) throw new Error(`insert into ${op.table} without a ${pkOf(op.table)}`);
        if (has(op.table, key)) throw new Error(`UNIQUE constraint failed: ${op.table}.${pkOf(op.table)}`);
        seen.set(`${op.table}\u0000${key}`, true);
      } else if (op.op === "update") {
        if (!has(op.table, key)) throw new MissingRow(`${op.table}/${key}`);
      } else seen.set(`${op.table}\u0000${key}`, false);
    }
    for (const op of ops) {
      const t = this.table(op.table);
      if (op.op === "insert") t.set(String(op.row[pkOf(op.table)]), MemoryRows.copy(op.row));
      else if (op.op === "update") t.set(op.id, { ...t.get(op.id)!, ...MemoryRows.copy(op.patch) });
      else t.delete(op.id);
    }
  }

  async bump(counter: string) {
    const t = this.table("counters");
    const n = Number(t.get(counter)?.n ?? 0) + 1;
    t.set(counter, { name: counter, n });
    return n;
  }
  async counter(name: string) {
    const r = this.table("counters").get(name);
    return r ? Number(r.n) : null;
  }

  async tables() { return [...this.tablesById.entries()].filter(([, rows]) => rows.size > 0).map(([name]) => name).sort(); }
  async readAll(table: string, offset: number, limit: number) {
    const keys = [...this.table(table).keys()].sort();
    return keys.slice(offset, offset + limit).map((k) => MemoryRows.copy(this.table(table).get(k)!));
  }
  async readAfter(table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">) {
    // Code-point order (= UTF-8 byte order), the order Firestore walks document ids in.
    const keys = [...this.table(table).keys()].filter((k) => after === null || compareStrings(k, after) > 0).sort(compareStrings);
    return pickColumns(keys.slice(0, Math.max(1, Math.floor(limit))).map((k) => MemoryRows.copy(this.table(table).get(k)!)), opts);
  }
  async writeAll(table: string, rows: Row[]) {
    for (const row of rows) {
      const key = row[pkOf(table)];
      if (key != null && key !== "") this.table(table).set(String(key), MemoryRows.copy(row));
    }
  }
  async count(table: string, where?: RowWhere) {
    assertWhere(where);
    return [...this.table(table).values()].filter((r) => rowMatches(r, where)).length;
  }
}
