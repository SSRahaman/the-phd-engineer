import { applyDocQuery, assertDocId, checkQuery, cleanDoc, holding, parseColl, type DocData, type DocQuery, type DocRow, type DocStore, type DocValue } from "./docs";

/**
 * The DocStore contract, held in memory — the reference implementation (see docs.ts for the
 * rules) and the document half of the `memory` backend.
 *
 * >>> RESTRICTION: nothing is persisted and nothing is shared between instances. It exists for
 * the tests and for trying the app with zero setup — never for real data.
 */
export class MemoryDocStore implements DocStore {
  private colls = new Map<string, Map<string, DocData>>();

  private coll(name: string): Map<string, DocData> {
    parseColl(name);
    let c = this.colls.get(name);
    if (!c) { c = new Map(); this.colls.set(name, c); }
    return c;
  }
  private static row<T>(id: string, data: DocData): DocRow<T> { return { ...(structuredClone(data) as T), id }; }

  async get<T = DocData>(coll: string, id: string) {
    assertDocId(id);
    const d = this.coll(coll).get(id);
    return d ? MemoryDocStore.row<T>(id, d) : null;
  }
  async set(coll: string, id: string, data: DocData) { assertDocId(id); this.coll(coll).set(id, cleanDoc(data)); }
  async setMany(coll: string, rows: Array<{ id: string; data: DocData }>) {
    for (const r of rows) await this.set(coll, r.id, r.data);
  }
  async create(coll: string, id: string, data: DocData) {
    assertDocId(id);
    const c = this.coll(coll);
    if (c.has(id)) return false;
    c.set(id, cleanDoc(data));
    return true;
  }
  async patch(coll: string, id: string, data: DocData, expectedRevision?: string) {
    assertDocId(id);
    const c = this.coll(coll);
    const cur = c.get(id);
    if (!cur || (expectedRevision !== undefined && cur.revision !== expectedRevision)) return false;
    c.set(id, { ...cur, ...cleanDoc(data) });
    return true;
  }
  async delete(coll: string, id: string) { assertDocId(id); this.coll(coll).delete(id); }
  private matching(coll: string, q: DocQuery | undefined): DocRow[] {
    checkQuery(q);
    return applyDocQuery([...this.coll(coll).entries()].map(([id, d]) => MemoryDocStore.row<DocData>(id, d)), q);
  }
  async query<T = DocData>(coll: string, q?: DocQuery) { return this.matching(coll, q) as DocRow<T>[]; }
  async count(coll: string, values: Record<string, DocValue>) { return this.matching(coll, holding(values)).length; }
  async increment(coll: string, id: string, field: string, by = 1) {
    assertDocId(id);
    const c = this.coll(coll);
    const cur = c.get(id) ?? {};
    const n = (typeof cur[field] === "number" ? (cur[field] as number) : 0) + by;
    c.set(id, { ...cur, [field]: n });
    return n;
  }
  async deleteWhere(coll: string, q?: DocQuery) {
    const hits = await this.query(coll, q);
    for (const h of hits) this.coll(coll).delete(h.id);
    return hits.length;
  }
  async names(): Promise<string[]> { return [...new Set((await this.collections()).map((c) => parseColl(c).name))]; }
  /** Every collection key that holds documents (`name` and `name/partition`). */
  async collections(): Promise<string[]> {
    return [...this.colls.entries()].filter(([, c]) => c.size > 0).map(([name]) => name).sort();
  }
}
