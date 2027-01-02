import { FieldPath, FieldValue, Timestamp } from "@google-cloud/firestore";
import { resetConfigCache } from "../src/lib/config";

/*
  A stand-in for the Firestore client, holding everything in this process.

  >>> WHY, when store.firestore.test.ts already runs on the emulator: the emulator needs Java, so on a
  computer without it the Firestore driver ran in no test at all. This one runs in every `npm test`.
  It also does two things the emulator does not: it counts reads and writes the way Firestore bills them, and the
  bytes it sends, and it can hold a query or a commit back, so that two of them overlap on purpose.
  >>> RESTRICTION: it knows the rules listed here and no others. The emulator remains the proof that the
  driver and Firestore agree; run both before a release that changes the driver.

  Rules it keeps, because the driver exists to deal with them:
  - `== null` matches a field written as null, never one that is absent
  - an inequality and an order skip documents without the field, and an inequality one with another type
  - at most 30 values in `in`, 500 writes and 10 MiB in a commit, 1 MiB in a document
  - a commit is all or nothing: 6 = exists already, 5 = nothing to update, 9 = changed since it was read
  - an update keeps the fields it does not name. `FieldValue.delete()` takes one away, in an update only. There
    `a.b` is the field b of the map a, and to take away what is not there changes nothing
  - `serverTimestamp()` is the moment a commit REACHES the server. It becomes visible later
  - when the answer to a commit gets lost, the client sends that commit again, and a transaction runs again as a whole
*/

type Data = Record<string, unknown>;
interface Version { data: Data; updated: number }
type Where = [field: string, op: "==" | "in" | ">", value: unknown];

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const nameOf = (f: string | FieldPath) => (typeof f === "string" ? f : "__name__");
/** Time here is a count of steps, one microsecond each, starting at a fixed moment. */
const START = Date.UTC(2026, 0, 1) * 1000;
const stamp = (micros: number) => new Timestamp(Math.floor(micros / 1e6), (micros % 1e6) * 1000);
const microsOf = (t: Timestamp) => t.seconds * 1e6 + t.nanoseconds / 1000;

const rank = (v: unknown) => (v === null ? 0 : typeof v === "boolean" ? 1 : typeof v === "number" ? 2 : v instanceof Timestamp ? 3 : typeof v === "string" ? 4 : 5);
function compare(a: unknown, b: unknown): number {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const [x, y] = a instanceof Timestamp ? [microsOf(a), microsOf(b as Timestamp)] : [a as string, b as string];
  return x < y ? -1 : x > y ? 1 : 0;
}
const sizeOf = (d: Data) => Object.entries(d).reduce((n, [k, v]) => n + k.length + 1 + (typeof v === "string" ? Buffer.byteLength(v) + 1 : Buffer.isBuffer(v) ? v.length : 8), 32);
const takesAway = (v: unknown) => v instanceof FieldValue && v.isEqual(FieldValue.delete());

export class FirestoreStandIn {
  readonly docs = new Map<string, Version>();
  /** Documents read, as Firestore bills them: every match, at least one a query, one a key, one for each 1,000 counted. */
  reads = 0;
  /** Documents written or deleted, in the commits that were accepted. */
  writes = 0;
  /** Bytes of the documents it sent, only the fields that were asked for. */
  sent = 0;
  /** Waits before a query is answered and before a commit of so many bytes becomes visible. Zero steps unless a test sets it. */
  pause: (what: "query" | "commit", bytes: number) => Promise<void> = async () => {};
  /** True for a commit that is stored, but whose answer gets lost. */
  loses: (paths: string[]) => boolean = () => false;
  /** Told of every document a commit changes, with the time the change became visible (null = deleted). */
  onChange: (path: string, data: Data | null, at: number) => void = () => {};
  /** The live queries (`onSnapshot`). They look again after each commit. */
  readonly live = new Set<() => void>();
  private micros = START;

  now(): number { return ++this.micros; }
  /** Let time pass, in milliseconds. */
  pass(ms: number): void { this.micros += ms * 1000; }
  /** The time now, in microseconds. */
  get clock(): number { return this.micros; }

  collection(path: string): Coll { return new Coll(this, path, {}); }
  async listCollections() { return [...new Set([...this.docs.keys()].map((k) => k.split("/")[0]))].map((id) => ({ id })); }
  async getAll(...refs: Ref[]) {
    await this.pause("query", 0);
    this.reads += refs.length;
    for (const r of refs) this.sent += sizeOf(this.docs.get(r.path)?.data ?? {});
    return refs.map((r) => this.snap(r));
  }
  snap(ref: Ref) {
    const v = this.docs.get(ref.path);
    return { ref, id: ref.id, exists: !!v, data: () => (v ? { ...v.data } : undefined), get: (f: string) => v?.data[f], updateTime: v && stamp(v.updated) };
  }
  batch() {
    const ops: Array<(at: number, next: Map<string, Version | null>) => void> = [];
    let bytes = 0;
    const add = (op: (typeof ops)[number], data: Data = {}) => { ops.push(op); bytes += sizeOf(data); return batch; };
    const whole = (data: Data) => { if (Object.values(data).some(takesAway)) throw fail(3, "FieldValue.delete() can only be used in an update"); return data; };
    const current = (path: string, next: Map<string, Version | null>) => (next.has(path) ? next.get(path) : this.docs.get(path)) ?? null;
    const guard = (cur: Version | null, pre?: { lastUpdateTime?: Timestamp }) => {
      if (pre?.lastUpdateTime && (!cur || cur.updated !== microsOf(pre.lastUpdateTime))) throw fail(cur ? 9 : 5, "the document has changed since it was read");
    };
    const put = (ref: Ref, data: Data, base: Data, at: number, next: Map<string, Version | null>) => {
      const merged: Data = { ...base };
      for (const [k, v] of Object.entries(data)) {
        const [map, inner] = k.split(".");
        if (inner) {
          if (!takesAway(v)) throw fail(12, "the stand-in can only take a field of a map away");
          if (merged[map]) merged[map] = Object.fromEntries(Object.entries(merged[map] as Data).filter(([f]) => f !== inner));
        } else if (takesAway(v)) delete merged[k];
        else if (v !== undefined) merged[k] = v instanceof FieldValue ? stamp(at) : v;
      }
      if (sizeOf(merged) > 1_048_576) throw fail(3, "a document may not be larger than 1 MiB");
      next.set(ref.path, { data: merged, updated: 0 });
    };
    const batch = {
      create: (ref: Ref, data: Data) => add((at, next) => { if (current(ref.path, next)) throw fail(6, "already exists"); put(ref, data, {}, at, next); }, whole(data)),
      set: (ref: Ref, data: Data) => add((at, next) => put(ref, data, {}, at, next), whole(data)),
      update: (ref: Ref, data: Data, pre?: { lastUpdateTime?: Timestamp }) => add((at, next) => { const cur = current(ref.path, next); guard(cur, pre); if (!cur) throw fail(5, "No document to update"); put(ref, data, cur.data, at, next); }, data),
      delete: (ref: Ref, pre?: { lastUpdateTime?: Timestamp }) => add((_at, next) => { guard(current(ref.path, next), pre); next.set(ref.path, null); }),
      commit: async () => { if (await batch.send()) await batch.send(); },
      /** Stores the writes. True when the answer gets lost. */
      send: async () => {
        if (ops.length > 500) throw fail(3, "at most 500 writes in one commit");
        if (bytes > 10 * 1_048_576) throw fail(3, "at most 10 MiB in one commit");
        const arrived = this.now();
        await this.pause("commit", bytes);
        const next = new Map<string, Version | null>();
        for (const op of ops) op(arrived, next);
        this.writes += ops.length;
        const at = this.now();
        for (const [path, v] of next) {
          if (v) this.docs.set(path, { ...v, updated: at }); else this.docs.delete(path);
          this.onChange(path, v && v.data, at);
        }
        for (const look of this.live) look();
        return this.loses([...next.keys()]);
      },
    };
    return batch;
  }
  async runTransaction<T>(fn: (tx: { get(r: Ref | Coll | Count): Promise<unknown>; set(r: Ref, d: Data): void }) => Promise<T>, opts?: { readOnly?: boolean }): Promise<T> {
    if (opts?.readOnly) {
      // The first read fixes the moment. The others wait for it, and see the same.
      let first: Promise<Moment> | null = null;
      return fn({
        get: async (r) => {
          const began = first;
          first ??= this.pause("query", 0).then(() => ({ docs: new Map(this.docs), at: this.now() }));
          const moment = await first;
          if (began) await this.pause("query", 0);
          return r instanceof Ref ? r.get() : r.get(moment);
        },
        set: () => { throw fail(3, "a read-only transaction cannot write"); },
      });
    }
    // One at a time: enough for a counter, which is all the driver uses it for.
    const turn = this.turn.then(async () => {
      for (;;) {
        const batch = this.batch();
        const out = await fn({ get: (r) => r.get(), set: (r, d) => { batch.set(r, d); } });
        if (!await batch.send()) return out;
      }
    });
    this.turn = turn.catch(() => {});
    return turn;
  }
  private turn: Promise<unknown> = Promise.resolve();
  async terminate() {}
}

class Ref {
  readonly db: FirestoreStandIn;
  readonly path: string;
  constructor(db: FirestoreStandIn, path: string) { this.db = db; this.path = path; }
  get id() { return this.path.slice(this.path.lastIndexOf("/") + 1); }
  collection(name: string) { return new Coll(this.db, `${this.path}/${name}`, {}); }
  async get() { return (await this.db.getAll(this))[0]; }
  // One write by itself is a commit with one write in it.
  create(data: Data) { return this.db.batch().create(this, data).commit(); }
  set(data: Data) { return this.db.batch().set(this, data).commit(); }
  delete() { return this.db.batch().delete(this).commit(); }
}

/** What a transaction sees: the documents as they were when it began. */
interface Moment { docs: ReadonlyMap<string, Version>; at: number }
interface Count { get(moment?: Moment): Promise<{ readTime: Timestamp; data(): { count: number } }> }

interface Shape { where?: Where[]; fields?: string[]; order?: [string, "asc" | "desc"][]; limit?: number; offset?: number; after?: unknown }

class Coll {
  readonly db: FirestoreStandIn;
  readonly path: string;
  readonly q: Shape;
  constructor(db: FirestoreStandIn, path: string, q: Shape) { this.db = db; this.path = path; this.q = q; }
  private with(more: Shape) { return new Coll(this.db, this.path, { ...this.q, ...more }); }
  doc(id: string) { return new Ref(this.db, `${this.path}/${id}`); }
  where(field: string, op: Where[1], value: unknown) {
    if (op === "in" && (value as unknown[]).length > 30) throw fail(3, "'IN' supports up to 30 comparison values");
    return this.with({ where: [...(this.q.where ?? []), [field, op, value]] });
  }
  select(...fields: string[]) { return this.with({ fields }); }
  orderBy(field: string | FieldPath, dir: "asc" | "desc" = "asc") { return this.with({ order: [...(this.q.order ?? []), [nameOf(field), dir]] }); }
  limit(limit: number) { return this.with({ limit }); }
  offset(offset: number) { return this.with({ offset }); }
  startAfter(after: unknown) { return this.with({ after }); }

  private async now(moment?: Moment): Promise<Moment> {
    if (moment) return moment;
    await this.db.pause("query", 0);
    return { docs: this.db.docs, at: this.db.now() };
  }
  private matches(docs: ReadonlyMap<string, Version>): Array<{ ref: Ref; data: Data; updated: number }> {
    const { where = [], order, after } = this.q;
    const at = (d: { ref: Ref; data: Data }, f: string) => (f === "__name__" ? d.ref.id : d.data[f]);
    const depth = this.path.split("/").length + 1;
    let found = [...docs]
      .filter(([path]) => path.startsWith(`${this.path}/`) && path.split("/").length === depth)
      .map(([path, v]) => ({ ref: new Ref(this.db, path), data: v.data, updated: v.updated }))
      .filter((d) => where.every(([f, op, v]) => {
        const have = d.data[f];
        if (have === undefined) return false;
        if (op === "==") return have === v;
        if (op === "in") return (v as unknown[]).includes(have);
        return rank(have) === rank(v) && compare(have, v) > 0;
      }));
    const by = order ?? [[where.find((w) => w[1] === ">")?.[0] ?? "__name__", "asc"] as const], first = by[0][0];
    // The id decides last, in the direction of the last order, as on the real one.
    const steps = [...by, ["__name__", by[by.length - 1][1]] as const];
    found = found.filter((d) => by.every(([f]) => at(d, f) !== undefined))
      .sort((a, b) => steps.reduce((was, [f, dir]) => was || compare(at(a, f), at(b, f)) * (dir === "desc" ? -1 : 1), 0));
    if (after !== undefined) found = found.filter((d) => compare(at(d, first), after) > 0);
    return found;
  }
  async get(moment?: Moment) {
    const { docs, at } = await this.now(moment);
    const { fields, limit = Infinity, offset = 0 } = this.q;
    const all = this.matches(docs).slice(0, offset + limit);
    this.db.reads += Math.max(1, all.length);
    const pick = (d: Data) => (fields ? Object.fromEntries(Object.entries(d).filter(([k]) => fields.includes(k))) : { ...d });
    return { readTime: stamp(at), docs: all.slice(offset).map((d) => { const data = pick(d.data); this.db.sent += sizeOf(data); return { ref: d.ref, id: d.ref.id, data: () => data }; }) };
  }
  /** Tells of the documents that match now, and later of each one that has come to match. Of nothing else, because `watch` asks for no more. */
  onSnapshot(next: (snap: { docChanges(): Array<{ type: "added"; doc: { id: string; data(): Data } }> }) => void): () => void {
    const told = new Set<string>();
    const look = () => {
      const added = this.matches(this.db.docs).filter((d) => !told.has(d.ref.path));
      if (!added.length) return;
      this.db.reads += added.length;
      for (const d of added) told.add(d.ref.path);
      next({ docChanges: () => added.map((d) => ({ type: "added", doc: { id: d.ref.id, data: () => ({ ...d.data }) } })) });
    };
    look();
    this.db.live.add(look);
    return () => { this.db.live.delete(look); };
  }
  count(): Count {
    return {
      get: async (moment) => {
        const { docs, at } = await this.now(moment);
        const count = this.matches(docs).length;
        this.db.reads += Math.max(1, Math.ceil(count / 1000));
        return { readTime: stamp(at), data: () => ({ count }) };
      },
    };
  }
}

/** Every `firestore()` call in this process now gets this stand-in. */
export function standInForFirestore(): FirestoreStandIn {
  process.env.PHD_GCP_PROJECT = "demo-phd";
  delete process.env.PHD_FIRESTORE_DATABASE;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  resetConfigCache();
  const db = new FirestoreStandIn();
  (globalThis as unknown as { __phdFirestore?: unknown }).__phdFirestore = { db, key: "demo-phd||" };
  return db;
}
