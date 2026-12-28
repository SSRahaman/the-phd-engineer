/**
 * DocStore — the small document seam every CROSS-DEVICE entity lives on.
 *
 * >>> WHY a second seam next to DataStore: DataStore is domain-shaped (≈110 methods, one per
 * question the dashboard asks) and carries the rules of the original data model (cascades, refs,
 * the bin). Sign-in, API tokens, devices, synced Claude Code sessions, attachments, live events
 * and workspace settings are none of that — each is "a keyed JSON document, listed by one or two
 * fields". They are written against these nine methods, which map straight onto Firestore
 * (firestore/docs.ts) and onto a Map for tests (docsMemory.ts).
 *
 * >>> RULES (they bind every adapter AND every caller — the conformance suite in
 * test/docstore.test.ts runs the same assertions against every adapter):
 *  - `coll` is `name` or `name/partition`. A partition is how a caller keeps one list small and
 *    ordered WITHOUT a composite index (e.g. `claudeTurns/<sessionId>`). See `parseColl`.
 *  - Documents are plain JSON objects. Only TOP-LEVEL scalar fields may appear in `where` /
 *    `orderBy`. Callers write an explicit `null` for a filterable field that has no value —
 *    `["x","==",null]` matches explicit nulls only, never a missing field.
 *  - At most ONE field may carry a non-equality operator, and an `orderBy` must be on that same
 *    field (or there is no inequality at all). That is exactly what Firestore can serve from
 *    single-field indexes plus, at worst, one composite — nothing here can need a query the cloud
 *    backend refuses.
 *  - Timestamps are ISO-8601 strings (they sort lexically, identically on every backend).
 *  - A string used in `where` / `orderBy` is at most 1000 characters. Longer strings are payload,
 *    not keys: the Firestore adapter stores them (and every object / array) outside its indexes.
 *  - A document stays under ~500 KB. Bigger payloads go to the ObjectStore and the document keeps
 *    the key. (Firestore's hard limit is 1 MiB per document.)
 *  - `undefined` values are dropped on write (JSON semantics) on every backend.
 *  - `expireAt` is the ONE reserved field name: an ISO-8601 string in this contract, which the
 *    Firestore adapter stores as a native timestamp so a TTL policy can delete the document on its
 *    own. It is a backstop only (Firestore may take a day to act on it) and it is NOT queryable.
 *    Anything that must expire on time also carries a plain `expiresAt` string, is checked on
 *    read, and is swept by housekeeping with `deleteWhere(coll, [["expiresAt","<",now]])`.
 *
 * >>> RESTRICTION: this module has NO imports and NO side effects — it is shared by server
 * adapters, by tests and by the device-agent bundle.
 */

export type DocValue = string | number | boolean | null;
export type DocOp = "==" | "<" | "<=" | ">" | ">=";

export interface DocQuery {
  where?: Array<[field: string, op: DocOp, value: DocValue]>;
  orderBy?: [field: string, dir: "asc" | "desc"];
  limit?: number;
  /**
   * Only documents whose id sorts AFTER this one — the cursor of a walk in document-id order
   * (Firestore: `orderBy(documentId()).startAfter(id)`). Allowed only when the query runs in id
   * order: no `orderBy` and no inequality.
   * >>> WHY a cursor and not an offset: a skipped document is still a billed read on Firestore, so
   * walking N documents by offset costs ~N²/(2·page) reads; and a document deleted before the
   * offset slides the next page past one it never returns. A field value is no cursor either when
   * many documents share it (a start time copied from a transcript) — the id is unique.
   */
  afterId?: string;
}

export type DocData = Record<string, unknown>;
export type DocRow<T = DocData> = T & { id: string };

export interface DocStore {
  get<T = DocData>(coll: string, id: string): Promise<DocRow<T> | null>;
  /** Create or fully replace. */
  set(coll: string, id: string, data: DocData): Promise<void>;
  /** Create ONLY if absent — atomic. Resolves false (nothing written) when the id already exists. */
  create(coll: string, id: string, data: DocData): Promise<boolean>;
  /** Shallow-merge top-level fields into an EXISTING document. Resolves false if absent or if the supplied revision no longer matches. Check and merge atomically. */
  patch(coll: string, id: string, data: DocData, expectedRevision?: string): Promise<boolean>;
  delete(coll: string, id: string): Promise<void>;
  query<T = DocData>(coll: string, q?: DocQuery): Promise<DocRow<T>[]>;
  /** How many documents hold each of these values. It reads none of them: Firestore bills one read for each 1,000 it counts. */
  count(coll: string, values: Record<string, DocValue>): Promise<number>;
  /** Atomically add `by` (default 1) to a numeric field, creating the document / field at 0. Resolves the new value. */
  /**
   * OPTIONAL: create-or-replace many documents of ONE collection in as few round trips as the
   * backend allows (Firestore: batches). Not atomic across batches. Use `setMany()` below, which
   * falls back to parallel `set` calls on an adapter without it.
   */
  setMany?(coll: string, rows: Array<{ id: string; data: DocData }>): Promise<void>;
  increment(coll: string, id: string, field: string, by?: number): Promise<number>;
  /** Delete every document that matches (all of them when `q` is omitted). Resolves how many were deleted. */
  deleteWhere(coll: string, q?: DocQuery): Promise<number>;
  /**
   * OPTIONAL: the name of every collection that holds something, without its partitions. A backup says which
   * of them this version of the app does not know (lib/backup).
   */
  names?(): Promise<string[]>;
  /**
   * OPTIONAL — only backends with server push (Firestore) implement it. Calls `onDocs` with every
   * document whose `field` is greater than `after`, as they are written, until the returned
   * function is called. Used by the live bus so a change on instance A reaches browsers on B.
   */
  watch?(coll: string, field: string, after: DocValue, onDocs: (docs: DocRow[]) => void): () => void;
}

/** Longest string that may be filtered or sorted on. See the rules above. */
export const MAX_QUERYABLE_STRING = 1000;

const NAME_RE = /^[a-z][A-Za-z0-9]*$/;
const PART_RE = /^[A-Za-z0-9._-]{1,200}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,200}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ParsedColl { name: string; partition: string | null }

/**
 * >>> WHY validate instead of escape: a collection / id travels into a Firestore document path
 * AND sometimes an object key. One strict grammar is safe in both; "escape it per use" is how a
 * `/` or `..` ends up meaning something in exactly one of them.
 */
export function parseColl(coll: string): ParsedColl {
  const slash = coll.indexOf("/");
  const name = slash === -1 ? coll : coll.slice(0, slash);
  const partition = slash === -1 ? null : coll.slice(slash + 1);
  if (!NAME_RE.test(name)) throw new Error(`invalid collection name: ${JSON.stringify(name)}`);
  if (partition !== null && (!PART_RE.test(partition) || partition === "." || partition === "..")) {
    throw new Error(`invalid collection partition: ${JSON.stringify(partition)}`);
  }
  return { name, partition };
}

export function assertDocId(id: string): string {
  if (typeof id !== "string" || !ID_RE.test(id) || id === "." || id === ".." || /^__.*__$/.test(id)) {
    throw new Error(`invalid document id: ${JSON.stringify(id)}`);
  }
  return id;
}

/** True when `s` can be used verbatim as a partition or a document id. */
export function isSafeDocKey(s: unknown): s is string {
  return typeof s === "string" && ID_RE.test(s) && s !== "." && s !== ".." && !/^__.*__$/.test(s);
}

/** What `count` counts, as a query. */
export const holding = (values: Record<string, DocValue>): DocQuery => ({ where: Object.entries(values).map(([field, value]) => [field, "==", value]) });

/** Throws on a query the contract forbids — adapters call this first so every backend rejects the same things. */
export function checkQuery(q: DocQuery | undefined): void {
  if (!q) return;
  let ineq: string | null = null;
  for (const [field, op, value] of q.where ?? []) {
    if (!FIELD_RE.test(field) || field === "id") throw new Error(`invalid query field: ${JSON.stringify(field)}`);
    if (value !== null && !["string", "number", "boolean"].includes(typeof value)) throw new Error(`query value for "${field}" must be a scalar`);
    if (typeof value === "string" && value.length > MAX_QUERYABLE_STRING) throw new Error(`query value for "${field}" is too long to be a key (${value.length} > ${MAX_QUERYABLE_STRING} characters)`);
    if (op === "==") continue;
    if (!["<", "<=", ">", ">="].includes(op)) throw new Error(`invalid query operator: ${JSON.stringify(op)}`);
    if (value === null) throw new Error(`"${field}" ${op} null is not a valid query`);
    if (ineq && ineq !== field) throw new Error(`only one field may carry an inequality (got "${ineq}" and "${field}")`);
    ineq = field;
  }
  if (q.orderBy) {
    const [field, dir] = q.orderBy;
    if (!FIELD_RE.test(field) || field === "id") throw new Error(`invalid orderBy field: ${JSON.stringify(field)}`);
    if (dir !== "asc" && dir !== "desc") throw new Error(`invalid orderBy direction: ${JSON.stringify(dir)}`);
    if (ineq && ineq !== field) throw new Error(`orderBy must be on the inequality field ("${ineq}"), got "${field}"`);
  }
  if (q.limit !== undefined && (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 10_000)) {
    throw new Error(`invalid query limit: ${JSON.stringify(q.limit)}`);
  }
  if (q.afterId !== undefined) {
    if (typeof q.afterId !== "string" || (q.afterId !== "" && !isSafeDocKey(q.afterId))) throw new Error(`invalid afterId: ${JSON.stringify(q.afterId)}`);
    if (q.orderBy || ineq) throw new Error("afterId pages in document-id order — it cannot be combined with orderBy or an inequality");
  }
}

/** Total order used by every in-memory comparison: null < boolean < number < string; missing sorts with null. */
function rank(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "boolean") return 1;
  if (typeof v === "number") return 2;
  if (typeof v === "string") return 3;
  return 4;
}

export function compareDocValues(a: unknown, b: unknown): number {
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 4) return 0;
  if (ra === 3) return compareStrings(a as string, b as string);
  return Number(a) - Number(b);
}

/**
 * Strings compare by Unicode CODE POINT — which is exactly UTF-8 byte order, the order Firestore
 * sorts strings in. (JavaScript's `<` compares UTF-16 code units and disagrees for characters
 * outside the Basic Multilingual Plane; using it would make the in-memory path sort an emoji-led
 * title differently from the cloud.)
 */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i), cb = b.charCodeAt(i);
    if (ca === cb) continue;
    // a surrogate (a character above U+FFFF) sorts AFTER every BMP character in code-point order
    const sa = ca >= 0xd800 && ca <= 0xdfff, sb = cb >= 0xd800 && cb <= 0xdfff;
    if (sa !== sb) return sa ? 1 : -1;
    return ca - cb;
  }
  return a.length - b.length;
}

function matches(row: DocData, where: NonNullable<DocQuery["where"]>): boolean {
  for (const [field, op, value] of where) {
    const v = row[field];
    if (op === "==") {
      if (value === null) { if (v !== null) return false; }   // explicit null only — a missing field does not match
      else if (v !== value) return false;
      continue;
    }
    // an inequality only ever matches a value of the SAME type (Firestore semantics)
    if (v === null || v === undefined || typeof v !== typeof value) return false;
    const c = compareDocValues(v, value);
    if (op === "<" ? !(c < 0) : op === "<=" ? !(c <= 0) : op === ">" ? !(c > 0) : !(c >= 0)) return false;
  }
  return true;
}

/**
 * The reference implementation of filter → sort → limit, in plain JS.
 *
 * >>> WHY it is exported: the in-memory adapter runs EVERY query through this (it is the
 * definition of the right answer), and the Firestore adapter runs it as the fallback
 * when a composite index is missing or still building — so the app degrades to "a little slower",
 * never to an error. Ties in `orderBy` break on document id, so paging is stable on every backend.
 */
export function applyDocQuery<T extends DocData>(rows: DocRow<T>[], q?: DocQuery): DocRow<T>[] {
  let out = q?.where?.length ? rows.filter((r) => matches(r, q.where!)) : rows.slice();
  const order = effectiveOrder(q);
  const byId = (a: DocRow<T>, b: DocRow<T>) => compareStrings(a.id, b.id);
  if (order) {
    const [field, dir] = order;
    // a document without the orderBy field is NOT returned (Firestore semantics) — keep backends identical
    out = out.filter((r) => r[field] !== undefined);
    const sign = dir === "desc" ? -1 : 1;
    // ties break on the document id IN THE SAME DIRECTION — again what Firestore does
    out.sort((a, b) => sign * (compareDocValues(a[field], b[field]) || byId(a, b)));
  } else {
    out.sort(byId);
    const after = q?.afterId;
    if (after) out = out.filter((r) => compareStrings(r.id, after) > 0);
  }
  return q?.limit ? out.slice(0, q.limit) : out;
}

/**
 * The order a query REALLY runs in. No `orderBy` + an inequality means "ascending by the inequality
 * field" (Firestore orders by it implicitly); no `orderBy` and no inequality means "by document id".
 * Adapters that push ordering to the server use this too, so `limit` cuts the same rows everywhere.
 */
export function effectiveOrder(q?: DocQuery): [field: string, dir: "asc" | "desc"] | null {
  if (q?.orderBy) return q.orderBy;
  const ineq = q?.where?.find(([, op]) => op !== "==");
  return ineq ? [ineq[0], "asc"] : null;
}

/** JSON round-trip: drops `undefined`, rejects what a document cannot hold (functions, bigint, cycles). */
export function cleanDoc(data: DocData): DocData {
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error("a document must be a plain object");
  const out = JSON.parse(JSON.stringify(data)) as DocData;
  delete out.id; // the id is the key, never a stored field — `get` adds it back
  return out;
}

/**
 * Write many documents of one collection. A transcript chunk becomes hundreds of turn rows; one
 * round trip each would make a sync take tens of seconds.
 */
export async function setMany(docs: DocStore, coll: string, rows: Array<{ id: string; data: DocData }>): Promise<void> {
  if (!rows.length) return;
  if (docs.setMany) return docs.setMany(coll, rows);
  for (let i = 0; i < rows.length; i += 20) {
    await Promise.all(rows.slice(i, i + 20).map((r) => docs.set(coll, r.id, r.data)));
  }
}

/** Each refused try means that somebody else's change was stored. */
const TRIES = 10;

/**
 * Change a document that is worked out from what it holds: read, change, write, and again when somebody else wrote
 * in between. `next` answers the fields to write, or null for none. Resolves what is stored then. Null: there is no
 * document. One that is deleted in this moment stays deleted.
 *
 * >>> WHY: written back as a whole, the later of two changes takes the earlier one away. A computer lost the link
 * of a folder in this way (#card1566). A field that does not depend on what is stored needs only `patch`.
 * >>> RULE: every change that another one builds on comes through here. Only a new `revision` tells the others of it.
 * >>> WHY it waits a moment before the next try: after an update of `phd` every open session reports the computer at
 * once. Of eight that began together, three were refused, and their conversations were not sent.
 */
export async function changeDoc<T extends object>(docs: DocStore, coll: string, id: string, next: (now: DocRow<T> | null) => Partial<T> | null): Promise<DocRow<T> | null> {
  for (let i = 0, was = false; i < TRIES; i++) {
    if (i) await new Promise((r) => setTimeout(r, Math.random() * 50 * i));
    const row = await docs.get<T & { revision?: string }>(coll, id);
    if (!row && was) return null;
    was = Boolean(row);
    if (row && !row.revision) {
      // Stored before it was changed here: there is nothing yet to compare with.
      await docs.patch(coll, id, { revision: crypto.randomUUID() });
      continue;
    }
    const to = next(row);
    if (!to) return row;
    const data = { ...to, revision: crypto.randomUUID() };
    if (row ? await docs.patch(coll, id, data, row.revision) : await docs.create(coll, id, data)) return { ...row, ...data, id } as unknown as DocRow<T>;
  }
  throw new Error(`${coll} ${id} is being changed again and again. Try again.`);
}
