import "server-only";
import { FieldPath, Timestamp, type CollectionReference, type DocumentData, type DocumentReference, type Query } from "@google-cloud/firestore";
import { loadConfig } from "../../config";
import {
  MAX_QUERYABLE_STRING, applyDocQuery, assertDocId, checkQuery, cleanDoc, compareDocValues, compareStrings, effectiveOrder, holding, parseColl,
  type DocData, type DocQuery, type DocRow, type DocStore, type DocValue,
} from "../docs";
import { collectionPrefix, docCollection, firestore } from "./client";

/**
 * DocStore on Firestore (Native mode).
 *
 *     name            →  collection  <prefix>_x_<name>
 *     name/partition  →  collection  <prefix>_x_<name>/<partition>/rows
 *
 * >>> DOCUMENT ENCODING — what is stored is NOT the caller's object verbatim:
 *  - every TOP-LEVEL scalar (string of at most 1000 characters, finite number, boolean, null) is
 *    a native Firestore field of the same name;
 *  - everything else at the top level (objects, arrays, longer strings) is packed into ONE JSON
 *    string in the reserved field `_j`, and merged back on read;
 *  - `expireAt` is a native Firestore timestamp (see below).
 *
 * >>> WHY pack instead of storing the object as it is:
 *  1. Firestore indexes EVERY native field automatically — including every key of a nested map
 *     and every element of an array. Each index entry is billed as part of the write, and a
 *     document may have at most 40,000 of them; one synced Claude transcript turn would pay for
 *     thousands of entries nobody can ever query.
 *  2. Firestore rejects an array directly inside an array. JSON allows it, and the contract
 *     (docs.ts) says a document is plain JSON.
 *  3. The contract only lets a query touch top-level scalars — so those, and only those, need to
 *     be visible to Firestore. `_j` is opaque payload: one field, one (truncated) index entry
 *     per direction, whatever is inside.
 *
 * >>> `expireAt`: an ISO-8601 string in the contract, a Timestamp in Firestore — a TTL policy only
 * acts on a timestamp field. It is read back as `Date.toISOString()` (identical to what was
 * written whenever the caller wrote that form, which every caller does). `null` means "no expiry".
 *
 * >>> RESTRICTION: `_j` is reserved — a document carrying a top-level field of that name is refused.
 *
 * >>> RESTRICTION (size): Firestore's hard limit is 1 MiB per document. An encoded document over
 * 900,000 bytes is refused here, with the collection and id in the message, rather than failing
 * inside the SDK with an error that names neither. Big payloads belong in the ObjectStore.
 */

const PACKED = "_j";
const EXPIRE = "expireAt";
const MAX_DOC_BYTES = 900_000;
const DELETE_BATCH = 400;
const MAX_TX_ATTEMPTS = 25;
const WATCH_RETRY_CAP_MS = 30_000;
const COLLECTIONS_CONCURRENCY = 16;

// gRPC status codes this adapter reacts to
const ALREADY_EXISTS = 6;
const FAILED_PRECONDITION = 9;
const STATUS_NAMES: Record<number, string> = {
  1: "CANCELLED", 2: "UNKNOWN", 3: "INVALID_ARGUMENT", 4: "DEADLINE_EXCEEDED", 5: "NOT_FOUND", 6: "ALREADY_EXISTS", 7: "PERMISSION_DENIED",
  8: "RESOURCE_EXHAUSTED", 9: "FAILED_PRECONDITION", 10: "ABORTED", 11: "OUT_OF_RANGE", 12: "UNIMPLEMENTED", 13: "INTERNAL", 14: "UNAVAILABLE",
  15: "DATA_LOSS", 16: "UNAUTHENTICATED",
};

function grpcCode(err: unknown): number | null {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "number" ? code : null;
}

/** A field NAME Firestore can hold natively and a query may address. Any other name travels inside `_j`. */
function isNativeName(field: string): boolean {
  // `__x__` is reserved by Firestore (`__name__` IS the document id); `_j` and `expireAt` are ours
  return /^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(field) && !/^__.*__$/.test(field) && field !== PACKED && field !== EXPIRE;
}

/** A VALUE stored as a native (indexed, queryable) field. */
function isNativeScalar(v: unknown): v is DocValue {
  return v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_QUERYABLE_STRING);
}

function expireTimestamp(v: unknown, where: string): Timestamp | null {
  if (v === null) return null;
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  if (Number.isNaN(ms)) throw new Error(`${where}: expireAt must be an ISO-8601 timestamp string (or null), got ${JSON.stringify(v)}`);
  return Timestamp.fromMillis(ms);
}

/** The caller's (already cleaned) object → the Firestore document. `where` names the document in errors. */
function encode(data: DocData, where: string): DocumentData {
  const out: DocumentData = {};
  const packed: [string, unknown][] = [];
  let bytes = Buffer.byteLength(where) + 64;   // document name + per-document overhead (Firestore's own accounting, rounded up)
  for (const [k, v] of Object.entries(data)) {
    if (k === PACKED) throw new Error(`${where}: "${PACKED}" is a reserved field name — rename the field`);
    if (k === EXPIRE) { out[k] = expireTimestamp(v, where); bytes += k.length + 9; continue; }
    if (isNativeName(k) && isNativeScalar(v)) {
      out[k] = v;
      bytes += k.length + 1 + (typeof v === "string" ? Buffer.byteLength(v) + 1 : typeof v === "number" ? 8 : 1);
    } else {
      packed.push([k, v]);
    }
  }
  if (packed.length) {
    // `Object.fromEntries` defines own properties — a field literally named "__proto__" stays data
    const json = JSON.stringify(Object.fromEntries(packed));
    out[PACKED] = json;
    bytes += PACKED.length + 2 + Buffer.byteLength(json);
  }
  if (bytes > MAX_DOC_BYTES) {
    throw new Error(`${where}: the document is ${bytes} bytes — over the ${MAX_DOC_BYTES}-byte limit of a Firestore document. Put the large payload in the object store and keep its key here.`);
  }
  return out;
}

/** The Firestore document → the caller's object (without the id). */
function decode(stored: DocumentData, where: string): DocData {
  const entries: [string, unknown][] = [];
  for (const [k, v] of Object.entries(stored)) {
    if (k === PACKED) {
      let unpacked: unknown;
      try { unpacked = JSON.parse(String(v)); } catch { throw new Error(`${where}: the stored document is corrupt (its "${PACKED}" field is not JSON)`); }
      if (unpacked && typeof unpacked === "object") entries.push(...Object.entries(unpacked as DocData));
    } else {
      entries.push([k, v instanceof Timestamp ? v.toDate().toISOString() : v]);
    }
  }
  return Object.fromEntries(entries);
}

/* ── missing composite indexes ─────────────────────────────────────────────────────────────── */

export interface MissingFirestoreIndex {
  /** The DocStore collection (`users`, or `claudeTurns/*` for every partition of a partitioned one). */
  collection: string;
  /** The Firestore collection id the index must be created on (a partition's documents live in `rows`). */
  collectionGroup: string;
  /** The index's fields, in order: the equality fields, then the sorted field. */
  fields: Array<[field: string, dir: "asc" | "desc"]>;
  /** The "create this index" console link Firestore put in its error, when it sent one. */
  url: string | null;
  /** When a query last asked for it in vain (`performance.now()`). */
  at: number;
}

const MAX_MISSING_INDEXES = 200;
const gMissing = globalThis as unknown as { __phdMissingFirestoreIndexes?: Map<string, MissingFirestoreIndex> };

/**
 * Every composite index a query has asked for and not found, since this process started or since `since`.
 *
 * >>> WHY a registry and not just a log line: the app keeps WORKING without the index (the query
 * falls back to filtering in memory — see `query`), so nothing fails and nobody looks at the
 * logs. The cloud self-check reads this list and shows the operator exactly which indexes to
 * create, with Firestore's own link. On globalThis for the same reason as the client: one list
 * per process, however many module graphs there are. Capped, so it can never grow without bound.
 * >>> RULE: no check clears it. A check counts what was asked for in vain since it began (`since`), and an index that was built
 * meanwhile is not among that. Each check cleared the list first, and of two at the same moment the second one took away what the
 * first had not read yet. The first then said that every index answers (#card2011).
 */
export function missingFirestoreIndexes(since = 0): MissingFirestoreIndex[] {
  return [...(gMissing.__phdMissingFirestoreIndexes?.values() ?? [])].filter((m) => m.at >= since);
}

function recordMissingIndex(c: Coll, q: DocQuery | undefined, err: unknown): void {
  const registry = (gMissing.__phdMissingFirestoreIndexes ??= new Map());
  const equalities = [...new Set((q?.where ?? []).filter(([, op]) => op === "==").map(([f]) => f))].sort(compareStrings);
  const order = effectiveOrder(q);
  // mirrors `nativeQuery`: a sort on an equality field is a sort by document id (only `desc` needs saying)
  const sorted: [string, "asc" | "desc"] | null = order && !equalities.includes(order[0]) ? order : order?.[1] === "desc" ? ["__name__", "desc"] : null;
  const fields: MissingFirestoreIndex["fields"] = [...equalities.map((f): [string, "asc"] => [f, "asc"]), ...(sorted ? [sorted] : [])];
  const collection = c.partition === null ? c.name : `${c.name}/*`;
  const key = `${c.ref.id}|${collection}|${fields.map(([f, d]) => `${f} ${d}`).join(",")}`;
  const message = err instanceof Error ? err.message : "";
  const url = /https:\/\/console\.[a-z.]*google\.com\/[^\s"')]+/.exec(message)?.[0] ?? null;
  // Put in anew each time: the one that nobody asked for in the longest time makes room, and the newest is always there.
  const known = registry.delete(key);
  registry.set(key, { collection, collectionGroup: c.ref.id, fields, url, at: performance.now() });
  if (registry.size > MAX_MISSING_INDEXES) registry.delete(registry.keys().next().value as string);
  if (known) return;
  console.warn(
    `[firestore] missing composite index on "${c.ref.id}" (${collection}): ${fields.map(([f, d]) => `${f} ${d}`).join(", ")} — ` +
    `the query is filtered in memory until it exists.${url ? ` Create it: ${url}` : ""}`,
  );
}

/* ── the adapter ───────────────────────────────────────────────────────────────────────────── */

interface Coll { name: string; partition: string | null; ref: CollectionReference; label: string }

export interface FirestoreDocStoreOptions {
  /**
   * TESTS ONLY. Called before a query is sent to Firestore; a returned error is thrown INSTEAD of
   * running the query. The emulator never asks for a composite index, so this is the only way to
   * exercise the missing-index path (an error with `code: 9`) — and to prove no other error takes it.
   */
  failNativeQuery?: (coll: string, q: DocQuery) => Error | null;
}

export class FirestoreDocStore implements DocStore {
  /** The tail of the write queue of each document that currently has one (see `serial`). */
  private readonly queues = new Map<string, Promise<void>>();

  private opts: FirestoreDocStoreOptions;
  constructor(opts: FirestoreDocStoreOptions = {}) { this.opts = opts; }

  /**
   * Run `fn` after every earlier `create` / `patch` / `increment` of the same document IN THIS
   * PROCESS.
   *
   * >>> WHY queue when the server already decides: the precondition (`create`) and the transaction
   * (`patch`, `increment`) are what make these correct across instances — and they stay. But
   * concurrent writers of ONE document do not wait for each other; all but one are turned away
   * and retry with backoff. A burst from a single instance (thirty requests bumping one counter)
   * then spends seconds retrying against itself — measured on the emulator: 18 s unqueued, under
   * 1 s queued. Lined up locally, a write only ever conflicts with ANOTHER instance, which is
   * rare and is exactly what the retry is for.
   */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.then(() => {}, () => {});   // a failure must not block (or fail) whoever is next in line
    this.queues.set(key, tail);
    void tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    return run;
  }

  private coll(coll: string): Coll {
    const { name, partition } = parseColl(coll);
    const top = firestore().collection(docCollection(name));
    return partition === null
      ? { name, partition, ref: top, label: name }
      : { name, partition, ref: top.doc(partition).collection("rows"), label: `${name}/${partition}` };
  }

  private doc(coll: string, id: string): { ref: DocumentReference; where: string } {
    const c = this.coll(coll);
    return { ref: c.ref.doc(assertDocId(id)), where: `${c.label}/${id}` };
  }

  /** A plain Error that says what to fix. Built from the status and message only — never from request metadata. */
  private explain(action: string, err: unknown): Error {
    const code = grpcCode(err);
    if (code === null) return err instanceof Error ? err : new Error(String(err));
    const { projectId, databaseId } = loadConfig().db;
    const detail = err instanceof Error ? err.message.replace(/^\d+ [A-Z_]+: /, "") : String(err);
    if (code === 7) {
      // >>> The deploy grants the role on ONE database, through an IAM condition — a project-wide grant reaches every database in the project.
      const db = databaseId || "(default)";
      return new Error(`Firestore refused to ${action} (PERMISSION_DENIED): the service account running this app needs roles/datastore.user on database "${db}", granted through an IAM condition${projectId ? ` (resource.name == "projects/${projectId}/databases/${db}")` : ""} — the deploy script grants it that way.`);
    }
    if (code === 16) {
      return new Error(`Firestore could not ${action} (UNAUTHENTICATED): no usable Google credentials — the app uses Application Default Credentials.`);
    }
    if (code === 5 && /database/i.test(detail)) {
      return new Error(`Firestore could not ${action} (NOT_FOUND): database "${databaseId || "(default)"}"${projectId ? ` in project "${projectId}"` : ""} does not exist — the deploy script creates it (check PHD_FIRESTORE_DATABASE).`);
    }
    return new Error(`Firestore could not ${action} (${STATUS_NAMES[code] ?? `status ${code}`}): ${detail}`);
  }

  private async guard<T>(action: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (err) { throw this.explain(action, err); }
  }

  async get<T = DocData>(coll: string, id: string): Promise<DocRow<T> | null> {
    const { ref, where } = this.doc(coll, id);
    const snap = await this.guard(`read ${where}`, () => ref.get());
    const stored = snap.data();
    return stored ? ({ ...decode(stored, where), id } as DocRow<T>) : null;
  }

  async set(coll: string, id: string, data: DocData): Promise<void> {
    const { ref, where } = this.doc(coll, id);
    const stored = encode(cleanDoc(data), where);
    await this.guard(`write ${where}`, () => ref.set(stored));
  }

  async setMany(coll: string, rows: Array<{ id: string; data: DocData }>): Promise<void> {
    // A Firestore batch takes up to 500 writes and 10 MiB; 200 keeps well inside both for our row sizes.
    for (let i = 0; i < rows.length; i += 200) {
      const batch = firestore().batch();
      let label = coll;
      for (const r of rows.slice(i, i + 200)) {
        const { ref, where } = this.doc(coll, r.id);
        label = where;
        batch.set(ref, encode(cleanDoc(r.data), where));
      }
      await this.guard(`write ${label} (batch)`, () => batch.commit());
    }
  }

  async create(coll: string, id: string, data: DocData): Promise<boolean> {
    const { ref, where } = this.doc(coll, id);
    const stored = encode(cleanDoc(data), where);
    try {
      // a precondition on the server: exactly one concurrent writer can win — on any instance
      await this.serial(ref.path, () => ref.create(stored));
      return true;
    } catch (err) {
      if (grpcCode(err) === ALREADY_EXISTS) return false;
      throw this.explain(`create ${where}`, err);
    }
  }

  /**
   * >>> WHY a transaction and not `update()`: a patch can move a field between the native fields
   * and `_j` (a scalar becomes an object, a short string grows past 1000 characters). Only
   * read → decode → merge → encode → replace guarantees the old copy is gone; a field-level
   * update would leave it behind and `get` would resurrect a stale value.
   */
  async patch(coll: string, id: string, data: DocData, expectedRevision?: string): Promise<boolean> {
    const { ref, where } = this.doc(coll, id);
    const add = cleanDoc(data);
    return this.guard(`update ${where}`, () => this.serial(ref.path, () => firestore().runTransaction(async (tx) => {
      const stored = (await tx.get(ref)).data();
      if (!stored) return false;
      const current = decode(stored, where);
      if (expectedRevision !== undefined && current.revision !== expectedRevision) return false;
      tx.set(ref, encode({ ...current, ...add }, where));
      return true;
    }, { maxAttempts: MAX_TX_ATTEMPTS })));
  }

  async delete(coll: string, id: string): Promise<void> {
    const { ref, where } = this.doc(coll, id);
    await this.guard(`delete ${where}`, () => ref.delete());
  }

  /** Server-side: filters, order and limit all pushed to Firestore. */
  private async nativeQuery(c: Coll, q: DocQuery | undefined): Promise<DocRow[]> {
    const simulated = this.opts.failNativeQuery?.(c.label, q ?? {});
    if (simulated) throw simulated;
    const where = q?.where ?? [];
    const pinned = new Map(where.filter(([, op]) => op === "==").map(([field, , value]) => [field, value]));
    const order = effectiveOrder(q);
    let query: Query = c.ref;
    for (const [field, op, value] of where) {
      /*
        >>> WHY an inequality on an equality-pinned field never reaches Firestore: `x == 5` already
        decides `x > 3`. Whether the backend accepts both on one field is not something the
        contract should depend on, so the shared reference implementation settles it here —
        either no document can match, or the inequality adds nothing.
      */
      if (op !== "==" && pinned.has(field)) {
        if (!applyDocQuery([{ id: "pinned", [field]: pinned.get(field) }], { where: [[field, op, value]] }).length) return [];
        continue;
      }
      query = query.where(field, op, Object.is(value, -0) ? 0 : value);   // `-0` is stored as 0 (JSON), so it is asked for as 0
    }
    /*
      >>> RULE (docs.ts): ties break on the document id IN THE DIRECTION OF THE SORT. Firestore
      does the same implicitly; saying it explicitly costs nothing (`__name__` is the tail of
      every index) and keeps the contract visible. A sort on an equality-pinned field is ALL
      ties, so it is a sort by id. With no order at all Firestore returns documents by id
      ascending — which is the contract too — and an explicit order there would only risk asking
      for an index a plain equality query never needs.
    */
    const sortField = order && !pinned.has(order[0]) ? order[0] : null;
    if (order && sortField) query = query.orderBy(sortField, order[1]);
    if (order && (sortField || order[1] === "desc")) query = query.orderBy(FieldPath.documentId(), order[1]);
    // `checkQuery` allows a cursor only in id order (no orderBy, no inequality): exactly this.
    if (q?.afterId) query = query.orderBy(FieldPath.documentId()).startAfter(q.afterId);
    if (q?.limit) query = query.limit(q.limit);
    const snap = await query.get();
    return snap.docs.map((d) => ({ ...decode(d.data(), `${c.label}/${d.id}`), id: d.id }));
  }

  /**
   * In memory: only the equality filters go to Firestore (they need no composite index — it
   * merges single-field indexes), then the shared `applyDocQuery` filters, sorts and cuts.
   */
  private async scanQuery(c: Coll, q: DocQuery | undefined): Promise<DocRow[]> {
    let query: Query = c.ref;
    for (const [field, op, value] of q?.where ?? []) {
      if (op === "==" && isNativeName(field)) query = query.where(field, "==", Object.is(value, -0) ? 0 : value);
    }
    const rows: DocRow[] = (await query.get()).docs.map((d) => ({ ...decode(d.data(), `${c.label}/${d.id}`), id: d.id }));
    /*
      >>> WHY drop rows whose sort field is packed: natively such a document has NO field of that
      name (an object, an array or a >1000-character string lives in `_j`), so the server-side
      query does not return it. The fallback must answer exactly like the query it stands in for —
      otherwise results would change the day the index finishes building.
    */
    const sortField = effectiveOrder(q)?.[0];
    const visible = sortField && isNativeName(sortField) ? rows.filter((r) => r[sortField] === undefined || isNativeScalar(r[sortField])) : rows;
    return applyDocQuery(visible, q);
  }

  /**
   * >>> WHY a fallback: Firestore refuses a query whose composite index does not exist or is still
   * building (FAILED_PRECONDITION). A fresh deployment has no composite indexes at all, and an
   * index takes minutes to build — the app must not be broken in the meantime. So that ONE error
   * degrades to "equality filters on the server, the rest in memory", and the missing index is
   * recorded once for the operator (`missingFirestoreIndexes`).
   *
   * >>> RULE: ONLY status 9 falls back. Any other error (permissions, outage, quota) is thrown —
   * a fallback that swallowed those would turn "Firestore is down" into slow, empty pages.
   */
  async query<T = DocData>(coll: string, q?: DocQuery): Promise<DocRow<T>[]> {
    checkQuery(q);
    const c = this.coll(coll);
    const fields = [...(q?.where ?? []).map(([f]) => f), ...(q?.orderBy ? [q.orderBy[0]] : [])];
    // a field Firestore cannot address natively (`expireAt`, `_j`, `__x__`) is only ever matched on the decoded document
    if (!fields.every(isNativeName)) return this.guard(`query ${c.label}`, () => this.scanQuery(c, q)) as Promise<DocRow<T>[]>;
    let refused: unknown;
    try {
      return (await this.nativeQuery(c, q)) as DocRow<T>[];
    } catch (err) {
      if (grpcCode(err) !== FAILED_PRECONDITION) throw this.explain(`query ${c.label}`, err);
      refused = err;
    }
    const rows = await this.guard(`query ${c.label}`, () => this.scanQuery(c, q));
    // recorded only once the fallback has ANSWERED — a status 9 that is not about an index fails there too, and is thrown
    recordMissingIndex(c, q, refused);
    return rows as DocRow<T>[];
  }

  /** Equal values only, so no index can be missing (`query` says when one is). */
  async count(coll: string, values: Record<string, DocValue>): Promise<number> {
    const q = holding(values);
    checkQuery(q);
    const c = this.coll(coll);
    // Such a field is not in the document under its own name: only a look inside tells.
    if (!Object.keys(values).every(isNativeName)) return (await this.query(coll, q)).length;
    let query: Query = c.ref;
    for (const [field, value] of Object.entries(values)) query = query.where(field, "==", Object.is(value, -0) ? 0 : value);
    return this.guard(`count ${c.label}`, async () => (await query.count().get()).data().count);
  }

  async increment(coll: string, id: string, field: string, by = 1): Promise<number> {
    const { ref, where } = this.doc(coll, id);
    if (!Number.isFinite(by)) throw new Error(`${where}: cannot increment "${field}" by ${String(by)}`);
    return this.guard(`increment ${where}.${field}`, () => this.serial(ref.path, () => firestore().runTransaction(async (tx) => {
      const stored = (await tx.get(ref)).data();
      const cur = stored ? decode(stored, where) : {};
      const next = (typeof cur[field] === "number" ? (cur[field] as number) : 0) + by;
      tx.set(ref, encode({ ...cur, [field]: next }, where));
      return next;
    }, { maxAttempts: MAX_TX_ATTEMPTS })));
  }

  /**
   * >>> WHY batches of 400 in a loop: one commit is bounded (by request size; for years by a hard
   * 500 writes), and a collection can hold far more matches than fit in one. Each pass re-runs
   * the query for the next slice and deletes it, until a pass comes back short.
   */
  async deleteWhere(coll: string, q?: DocQuery): Promise<number> {
    checkQuery(q);
    const c = this.coll(coll);
    const max = q?.limit ?? Infinity;
    // an order only matters together with a limit ("the oldest 100"); without one, everything that matches goes
    const filtered = Boolean(q?.where?.length || (q?.orderBy && q.limit));
    let deleted = 0;
    while (deleted < max) {
      const want = Math.min(DELETE_BATCH, max - deleted);
      const ids = filtered
        ? (await this.query(coll, { ...q, limit: want })).map((d) => d.id)
        : (await this.guard(`query ${c.label}`, () => c.ref.select().limit(want).get())).docs.map((d) => d.id);   // ids only — no document bodies
      if (!ids.length) break;
      const batch = firestore().batch();
      for (const id of ids) batch.delete(c.ref.doc(id));
      await this.guard(`delete from ${c.label}`, () => batch.commit());
      deleted += ids.length;
      if (ids.length < want) break;
    }
    return deleted;
  }

  /**
   * Server push: `onDocs` gets every document whose `field` is greater than `after` — first the
   * ones already stored, then each new one as it is written — until the returned function is called.
   *
   * >>> RULE: this never throws into the caller and never gives up. A listener error (a dropped
   * stream, a restarted backend) re-subscribes from the HIGHEST value delivered so far, with
   * exponential backoff capped at 30 s. `field` must therefore only ever grow (a sequence number,
   * a timestamp): a document written later with a value at or below the cursor is not delivered.
   *
   * >>> Only ADDED documents are delivered. A change to a document already delivered, or its
   * deletion (housekeeping sweeping old events), is not news for a feed.
   */
  watch(coll: string, field: string, after: DocValue, onDocs: (docs: DocRow[]) => void): () => void {
    try {
      parseColl(coll);
      checkQuery({ where: after === null ? [] : [[field, ">", after]], orderBy: [field, "asc"] });
      if (!isNativeName(field)) throw new Error(`"${field}" is not a field Firestore can watch`);
    } catch (err) {
      // a mistake in the CALL can never start working — say so once instead of retrying for ever
      console.error(`[firestore] cannot watch "${coll}":`, err instanceof Error ? err.message : err);
      return () => {};
    }

    let stopped = false;
    let unsubscribe: (() => void) | null = null;
    let timer: NodeJS.Timeout | null = null;
    let attempt = 0;
    let cursor: DocValue = after;

    const retry = (err: unknown): void => {
      unsubscribe = null;
      if (stopped) return;
      const delay = Math.min(WATCH_RETRY_CAP_MS, 1000 * 2 ** attempt++);
      console.warn(`[firestore] the live listener on "${coll}" stopped (${err instanceof Error ? err.message : String(err)}) — retrying in ${delay} ms`);
      timer = setTimeout(subscribe, delay);
      timer.unref();   // a pending retry must never keep the process alive
    };

    const subscribe = (): void => {
      timer = null;
      if (stopped) return;
      try {
        const c = this.coll(coll);
        // `> null` is not a query; "after null" means every value that sorts after null
        const query = cursor === null ? c.ref.orderBy(field).startAfter(null) : c.ref.where(field, ">", cursor).orderBy(field);
        unsubscribe = query.onSnapshot((snap) => {
          attempt = 0;
          const docs: DocRow[] = [];
          for (const change of snap.docChanges()) {
            if (change.type !== "added") continue;
            try { docs.push({ ...decode(change.doc.data(), `${c.label}/${change.doc.id}`), id: change.doc.id }); }
            catch (err) { console.error(`[firestore] the live listener on "${coll}" skipped a document:`, err instanceof Error ? err.message : err); }
          }
          if (!docs.length) return;
          docs.sort((a, b) => compareDocValues(a[field], b[field]) || compareStrings(a.id, b.id));
          const last = docs[docs.length - 1][field];
          if (isNativeScalar(last) && compareDocValues(last, cursor) > 0) cursor = last;
          try { onDocs(docs); }
          catch (err) { console.error(`[firestore] the live handler for "${coll}" threw:`, err instanceof Error ? err.message : err); }
        }, retry);
      } catch (err) {
        retry(err);
      }
    };

    subscribe();
    return () => {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try { unsubscribe?.(); } catch { /* the client is already closed */ }
      unsubscribe = null;
    };
  }

  /** The collections of this workspace by their name. The other names are another workspace's, or the DataStore's tables. */
  private async tops(): Promise<Map<string, CollectionReference>> {
    const prefix = `${collectionPrefix()}_x_`;
    const all = (await firestore().listCollections()).map((c): [string, CollectionReference] => [c.id.startsWith(prefix) ? c.id.slice(prefix.length) : "", c]);
    return new Map(all.filter(([name]) => /^[a-z][A-Za-z0-9]*$/.test(name)));
  }
  async names(): Promise<string[]> { return this.guard("list collections", async () => [...(await this.tops()).keys()]); }

  /**
   * Every collection key that holds at least one document (`name` and `name/partition`).
   * For tests and a migration: it walks the whole namespace, at a read or more for each document. The backup
   * finds the partitions through the rows that own them (lib/backup/plan.ts).
   *
   * >>> WHY `listDocuments()`: a partition's parent document (`<name>/<partition>`) is never
   * written — only its `rows` subcollection is. A query cannot see such a "missing" document,
   * but `listDocuments()` returns it, which is the only way to discover the partitions.
   */
  async collections(): Promise<string[]> {
    const out: string[] = [];
    await this.guard("list collections", async () => {
      for (const [name, top] of await this.tops()) {
        if (!(await top.select().limit(1).get()).empty) out.push(name);
        const parents = await top.listDocuments();
        for (let i = 0; i < parents.length; i += COLLECTIONS_CONCURRENCY) {
          const slice = parents.slice(i, i + COLLECTIONS_CONCURRENCY);
          const holds = await Promise.all(slice.map(async (p) => !(await p.collection("rows").select().limit(1).get()).empty));
          slice.forEach((p, j) => { if (holds[j]) out.push(`${name}/${p.id}`); });
        }
      }
    });
    return out.sort(compareStrings);
  }
}

/** The Firestore DocStore adapter. */
export function makeFirestoreDocStore(): DocStore {
  return new FirestoreDocStore();
}
