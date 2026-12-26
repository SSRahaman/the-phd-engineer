import { MemoryRows } from "../src/lib/store/memoryRows";
import { MemoryDocStore } from "../src/lib/store/docsMemory";
import { pkOf, type FindOpts, type RowOp, type RowWhere } from "../src/lib/store/rows";
import type { DocQuery } from "../src/lib/store/docs";

/*
  Counts what a piece of code reads the way Firestore bills it, on the memory backend: every row a
  query matches on the server, at least one for each query, and one for each key looked up. A counter is
  a row that is read, and read and written when it goes up. A filter
  on "has no value" beside another filter runs in memory (firestore/rows.ts), so the rows it drops
  are still billed. Document-store collections are counted under "x:<name>".
*/
export interface Reads { total: number; by: Record<string, number>; writes: number }

let meter: Reads | null = null;
const add = (table: string, n: number) => { if (meter) { meter.total += n; meter.by[table] = (meter.by[table] ?? 0) + n; } };

const rows = MemoryRows.prototype, find = rows.find, get = rows.get, readAfter = rows.readAfter, write = rows.write;
rows.get = function (table: string, id: string) { add(table, 1); return get.call(this, table, id); };
rows.find = async function (table: string, where?: RowWhere, opts?: FindOpts) {
  if (meter) {
    const all = Object.entries(where ?? {}), sent = all.filter(([, v]) => v !== null);
    const list = all.find((e): e is [string, (string | number)[]] => Array.isArray(e[1]))?.[1];
    if (list && where?.[pkOf(table)] === list) add(table, new Set(list).size);
    else if (!list || list.length) {
      const matched = (await find.call(this, table, Object.fromEntries(sent.length ? sent : all))).length;
      const limited = opts?.limit != null && (sent.length === all.length || !sent.length) ? Math.min(matched, opts.limit) : matched;
      add(table, Math.max(limited, list ? Math.ceil(new Set(list).size / 30) : 1));
    }
  }
  return find.call(this, table, where, opts);
};
rows.readAfter = async function (table: string, after: string | null, limit: number, opts?: Pick<FindOpts, "omit">) {
  const found = await readAfter.call(this, table, after, limit, opts);
  add(table, Math.max(1, found.length));
  return found;
};
const counter = rows.counter, bump = rows.bump;
rows.counter = function (name: string) { add("counters", 1); return counter.call(this, name); };
rows.bump = function (name: string) { add("counters", 1); if (meter) meter.writes++; return bump.call(this, name); };
rows.write = function (ops: RowOp[]) { if (meter) meter.writes += ops.length; return write.call(this, ops); };

const docs = MemoryDocStore.prototype, docGet = docs.get, docQuery = docs.query;
docs.get = function <T>(coll: string, id: string) { add("x:" + coll.split("/")[0], 1); return docGet.call(this, coll, id) as ReturnType<typeof docGet<T>>; };
docs.query = async function <T>(coll: string, q?: DocQuery) {
  const found = await docQuery.call(this, coll, q);
  add("x:" + coll.split("/")[0], Math.max(1, found.length));
  return found as Awaited<ReturnType<typeof docQuery<T>>>;
};

/** Run `f` and say what it read. */
export async function readsOf(f: () => Promise<unknown>): Promise<Reads> {
  const mine: Reads = (meter = { total: 0, by: {}, writes: 0 });
  try { await f(); } finally { meter = null; }
  return mine;
}
